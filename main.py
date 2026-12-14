import json
import os
import time
import uuid
from urllib.parse import quote

from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, UploadFile, File, Form
from typing import List, Dict

# تهيئة تطبيق FastAPI
app = FastAPI()
from fastapi.responses import FileResponse, JSONResponse

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ICONS_DIR = BASE_DIR  # الأيقونات في جذر المشروع

# بيانات تطبيق الويب عشان اللعبة تتثبت على الشاشة الرئيسية
MANIFEST = {
    "name": "هبد X هبد",
    "short_name": "هبد X هبد",
    "description": "لعبة تخمين الكلمات بالأسئلة",
    "lang": "ar",
    "dir": "rtl",
    "start_url": "/",
    "scope": "/",
    "display": "standalone",
    "orientation": "portrait",
    "background_color": "#ffe4e1",
    "theme_color": "#ff4d6d",
    "icons": [
        {"src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any"},
        {"src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any"},
        {"src": "/icons/icon-maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable"},
    ],
}

ALLOWED_ICONS = {
    "icon-512.png",
    "icon-192.png",
    "apple-touch-icon-180.png",
    "icon-32.png",
    "icon-maskable-512.png",
}

@app.get("/")
def home():
    # بنقدّم صفحة اللعبة نفسها بدل ما نرجّع JSON
    # no-cache: المتصفح يسأل السيرفر كل مرة بدل ما يفتح نسخة قديمة من الكاش
    return FileResponse(os.path.join(BASE_DIR, "game.html"),
                        headers={"Cache-Control": "no-cache, must-revalidate"})

@app.get("/manifest.json")
def web_manifest():
    return JSONResponse(MANIFEST, media_type="application/manifest+json")

@app.get("/icons/{name}")
def icon(name: str):
    if name not in ALLOWED_ICONS:
        raise HTTPException(status_code=404, detail="icon not found")
    return FileResponse(os.path.join(ICONS_DIR, name), media_type="image/png")

@app.get("/favicon.ico")
def favicon():
    return FileResponse(os.path.join(ICONS_DIR, "icon-32.png"), media_type="image/png")

@app.get("/health")
def health():
    return {"status": "Habd X Habd Server is Running!"}


# ================= المكالمة الصوتية (Voice) =================
# صفحة الصوت (لو مش موجودة، اللعبة بتشتغل عادي من غير مايك)
@app.get("/voice.js")
def voice_js():
    path = os.path.join(BASE_DIR, "voice.js")
    if not os.path.exists(path):
        raise HTTPException(status_code=404, detail="voice.js not found")
    return FileResponse(path, media_type="application/javascript",
                        headers={"Cache-Control": "no-cache, must-revalidate"})


# ================= الرسايل الصوتية (Voice notes) =================
# بنسجل من المايك، بنرفع المقطع، السيرفر بيحفظه في الروم،
# والطرف التاني بيشغله وقت ما يحب. مش بث مباشر.
VOICE_DIR = os.environ.get("VOICE_DIR", os.path.join(BASE_DIR, "voice_notes"))
MAX_CLIP_BYTES = 3 * 1024 * 1024      # أقصى حجم للمقطع: 3 ميجا
MAX_CLIPS_PER_ROOM = 40               # بعد كده بنمسح الأقدم

# مقاطع كل روم: {room_id: [clip, ...]}
voice_clips: Dict[str, List[Dict]] = {}


def _safe_room(room_id: str) -> str:
    keep = "".join(ch for ch in room_id if ch.isalnum() or ch in "-_")
    return (keep or "room")[:48]


def _room_dir(room_id: str) -> str:
    return os.path.join(VOICE_DIR, _safe_room(room_id))


def _public_clip(clip: Dict) -> Dict:
    # بنشيل اسم الملف الداخلي من اللي بيطلع للناس
    return {k: v for k, v in clip.items() if k != "file"}


def purge_room_voice(room_id: str) -> None:
    # بنمسح مقاطع الروم لما الروم تقفل
    voice_clips.pop(room_id, None)
    folder = _room_dir(room_id)
    if os.path.isdir(folder):
        for name in os.listdir(folder):
            try:
                os.remove(os.path.join(folder, name))
            except OSError:
                pass
        try:
            os.rmdir(folder)
        except OSError:
            pass


# رفع مقطع صوتي للروم (بيشتغل من اللعبة ومن أي عميل تاني بـ curl)
@app.post("/rooms/{room_id}/voice")
async def post_voice(
    room_id: str,
    file: UploadFile = File(...),
    sender: str = Form("لاعب"),
    duration_ms: int = Form(0),
):
    if room_id not in manager.rooms_state:
        raise HTTPException(status_code=404, detail="مفيش غرفة بالكود ده")

    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="الملف فاضي")
    if len(data) > MAX_CLIP_BYTES:
        raise HTTPException(status_code=413, detail="المقطع كبير أوي")

    mime = (file.content_type or "audio/webm").split(";")[0].strip()
    ext = ".m4a" if "mp4" in mime else (".ogg" if "ogg" in mime else ".webm")

    clips = voice_clips.setdefault(room_id, [])
    if len(clips) >= MAX_CLIPS_PER_ROOM:
        oldest = clips.pop(0)
        try:
            os.remove(os.path.join(_room_dir(room_id), oldest["file"]))
        except OSError:
            pass

    clip_id = uuid.uuid4().hex[:12]
    folder = _room_dir(room_id)
    os.makedirs(folder, exist_ok=True)
    filename = clip_id + ext
    with open(os.path.join(folder, filename), "wb") as fh:
        fh.write(data)

    clip = {
        "id": clip_id,
        "sender": sender,
        "created_at": int(time.time() * 1000),
        "duration_ms": max(0, int(duration_ms or 0)),
        "size": len(data),
        "mime": mime,
        "url": "/rooms/%s/voice/%s" % (quote(room_id, safe=""), clip_id),
        "file": filename,
    }
    clips.append(clip)

    # إشعار فوري للطرفين — حتى لو المقطع اترفع من برّه اللعبة
    await manager.broadcast_to_room(
        json.dumps({"type": "voice_note", "clip": _public_clip(clip)}), room_id
    )
    return JSONResponse(_public_clip(clip), status_code=201)


# لستة مقاطع الروم (اللي بيقراها أي عميل)
@app.get("/rooms/{room_id}/voice")
def list_voice(room_id: str):
    return JSONResponse({"clips": [_public_clip(c) for c in voice_clips.get(room_id, [])]})


# المقطع نفسه (الرابط اللي بيتشغل)
@app.get("/rooms/{room_id}/voice/{clip_id}")
def get_voice(room_id: str, clip_id: str):
    for clip in voice_clips.get(room_id, []):
        if clip["id"] == clip_id:
            path = os.path.join(_room_dir(room_id), clip["file"])
            if os.path.exists(path):
                return FileResponse(path, media_type=clip["mime"])
            break
    raise HTTPException(status_code=404, detail="المقطع مش موجود")


import random

# قاعدة بيانات الكلمات السرية مقسمة لتصنيفات (كل تصنيف 50 كلمة)
WORDS_DATABASE = {
    "حيوانات": ["أسد", "نمر", "فيل", "زرافة", "قرد", "حصان", "حمار وحشي", "كلب", "قطة", "فأر", "أرنب", "دب", "ثعلب", "ذئب", "غزال", "تمساح", "ثعبان", "سلحفاة", "ضفدع", "سمكة القرش", "حوت", "دولفين", "أخطبوط", "نسر", "صقر", "بومة", "عصفور", "حمامة", "بطريق", "نعامة", "طاووس", "دجاجة", "بقرة", "خروف", "ماعز", "جمل", "خنزير", "ديناصور", "تنين", "وحيد القرن", "فرس النهر", "كنغر", "كوالا", "باندا", "خفاش", "سنجاب", "قنفذ", "حرباء", "عقرب", "عنكبوت"],
    "فواكه وخضروات": ["تفاح", "موز", "برتقال", "عنب", "مانجو", "فراولة", "بطيخ", "شمام", "خوخ", "مشمش", "برقوق", "كرز", "رمان", "تين", "تمر", "جوافة", "كيوي", "أناناس", "جوز الهند", "بابايا", "أفوكادو", "ليمون", "طماطم", "خيار", "بصل", "ثوم", "بطاطس", "جزر", "باذنجان", "كوسة", "فلفل", "كرنب", "خس", "سبانخ", "بقدونس", "كزبرة", "نعناع", "بروكلي", "قرنبيط", "فجل", "لفت", "بنجر", "بازلاء", "فاصوليا", "لوبيا", "عدس", "حمص", "فول", "ذرة", "يقطين"],
    "أجهزة وأدوات": ["تلفزيون", "ثلاجة", "غسالة", "بوتاجاز", "ميكروويف", "خلاط", "مكواة", "مكنسة كهربائية", "مروحة", "تكييف", "دفاية", "سخان مياه", "كمبيوتر", "لابتوب", "موبايل", "تابلت", "سماعات", "كاميرا", "بلايستيشن", "راوتر", "ساعة ذكية", "طابعة", "ماكينة قهوة", "محمصة خبز", "غسالة أطباق", "مجفف شعر", "ماكينة حلاقة", "مصباح", "كشاف", "شاحن", "باور بانك", "راديو", "ميكروفون", "شاشة", "كيبورد", "ماوس", "فلاشة", "هارد ديسك", "كابل", "مشترك كهربائي", "ميزان", "مفرمة", "عجانة", "غلاية مياه", "مكواة شعر", "جهاز تدليك", "جهاز قياس الضغط", "تلسكوب", "ميكروسكوب", "روبوت"],
    "مهن ووظائف": ["طبيب", "مهندس", "معلم", "محامي", "ضابط", "قاضي", "محاسب", "مدير", "سكرتير", "موظف استقبال", "مبرمج", "مصمم", "كاتب", "صحفي", "مذيع", "ممثل", "مغني", "رسام", "موسيقي", "طباخ", "خباز", "جزار", "حلاق", "خياط", "نجار", "حداد", "سباك", "كهربائي", "ميكانيكي", "سائق", "طيار", "مضيف طيران", "قبطان", "بحار", "صياد", "فلاح", "عامل نظافة", "حارس أمن", "عامل بناء", "مرشد سياحي", "مترجم", "مصور", "رياضي", "حكم", "مدرب", "رائد فضاء", "عالم", "باحث", "صيدلي", "ممرض"],
    "وسائل نقل": ["سيارة", "أتوبيس", "ميكروباص", "تاكسي", "قطار", "مترو", "ترام", "طائرة", "هليكوبتر", "سفينة", "مركب", "يخت", "غواصة", "دراجة", "موتوسيكل", "سكوتر", "توك توك", "عربة كارو", "جرار", "دبابة", "سيارة إسعاف", "سيارة إطفاء", "سيارة شرطة", "عربة نقل", "ونش", "لودر", "حفار", "منطاد", "تلفريك", "مركبة فضائية", "صاروخ", "حافلة مدرسية", "عربة تسوق", "عربة أطفال", "عربة حصان", "زلاجة", "لوح تزلج", "يونيسايكل", "دراجة مائية", "قارب مطاطي", "عربة جولف", "كرفان", "سيارة سباق", "سيارة أجرة", "عربة قطار", "قارب شراعي", "عبارة", "كاسحة جليد", "سيارة قمامة"]
}

# كلاس مدير الاتصالات (عسكري المرور وحكم المباراة)
class ConnectionManager:
    def __init__(self):
        # القاموس ده هيشيل رقم الروم، وجواه قائمة باللاعبين
        self.active_connections: Dict[str, List[WebSocket]] = {}
        # قاموس لحفظ حالة اللعبة لكل روم
        self.rooms_state: Dict[str, Dict] = {}

    async def connect(self, websocket: WebSocket, room_id: str, player_name: str, action: str, rounds: int = 4):
        # قبول الاتصال مبدئياً
        await websocket.accept()
        
        if action == "create":
            # لو بيكريت روم، نأسسها من الصفر ونحفظ "الهدف النهائي"
            self.active_connections[room_id] = []
            self.rooms_state[room_id] = {
                "players": [], 
                "turn_index": 0, 
                "scores": {},
                "turn_phase": "ask",
                "target_score": rounds # حفظنا عدد الجولات
            }
        elif action == "join":
            # لو بينضم، نشيك الأول الروم دي موجودة ولا لأ
            if room_id not in self.rooms_state:
                # نبعتله رسالة خطأ ونقفل الاتصال في وشه
                await websocket.send_text(json.dumps({"type": "error", "message": "الكود غلط! مفيش غرفة بالاسم ده."}))
                await websocket.close()
                return False # نرجع False عشان السيرفر مايكملش
        
        # لو الدنيا تمام نكمل عادي
        if room_id not in self.active_connections:
             self.active_connections[room_id] = []
        self.active_connections[room_id].append(websocket)
        
        if player_name not in self.rooms_state[room_id]["players"]:
            self.rooms_state[room_id]["players"].append(player_name)
            self.rooms_state[room_id]["scores"][player_name] = 0
            
        return True

    def disconnect(self, websocket: WebSocket, room_id: str, player_name: str):
        if room_id in self.active_connections:
            self.active_connections[room_id].remove(websocket)
            if len(self.active_connections[room_id]) == 0:
                del self.active_connections[room_id]
                if room_id in self.rooms_state:
                    del self.rooms_state[room_id]
                purge_room_voice(room_id)

    async def broadcast_to_room(self, message: str, room_id: str):
        if room_id in self.active_connections:
            for connection in self.active_connections[room_id]:
                await connection.send_text(message)

    def switch_turn(self, room_id: str):
        state = self.rooms_state.get(room_id)
        if state and len(state["players"]) == 2:
            state["turn_index"] = 1 - state["turn_index"] 
            return state["players"][state["turn_index"]]
        return None

    def add_score_to_opponent(self, room_id: str, current_player: str):
        state = self.rooms_state.get(room_id)
        if state:
            for p in state["players"]:
                if p != current_player:
                    state["scores"][p] += 1
                    return p, state["scores"][p] 
        return None, 0

manager = ConnectionManager()

@app.websocket("/ws/{room_id}/{player_name}")
async def websocket_endpoint(websocket: WebSocket, room_id: str, player_name: str, action: str = "join", rounds: int = 4):
    # بنستقبل الـ action والـ rounds من الرابط
    success = await manager.connect(websocket, room_id, player_name, action, rounds)
    if not success:
        return # لو الروم مش موجودة نوقف هنا ومندخلوش
    
    join_msg = json.dumps({"type": "system", "message": f"🔔 {player_name} دخل الروم!"})
    await manager.broadcast_to_room(join_msg, room_id)
    
    # ------------------- إطلاق صافرة البداية -------------------
    state = manager.rooms_state.get(room_id)
    if state and len(state["players"]) == 2:
        first_player = state["players"][0]
        second_player = state["players"][1] 
        state["turn_phase"] = "ask"
        # تهيئة سجل الكروت المستخدمة لكل لاعب
        state["used_cards"] = {p: {"red_card": False, "green_card": False, "hints_count": 0} for p in state["players"]}
        
        # --- التعديل الجديد: سحب الكلمات السرية ---
        # نختار تصنيف عشوائي
        category = random.choice(list(WORDS_DATABASE.keys()))

        state.setdefault("used_categories", []).append(category)
        # نسحب كلمتين مختلفتين من التصنيف ده
        secret_words = random.sample(WORDS_DATABASE[category], 2)

        # نربط كل لاعب بالكلمة اللي "المفروض يخمنها"
        state["words_to_guess"] = {
            first_player: secret_words[0],
            second_player: secret_words[1]
        }
        # ----------------------------------------
        
        start_msg = json.dumps({
            "type": "game_start",
            "current_turn": first_player,
            "phase": "ask",
            "message": f"🚀 اللعبة بدأت! التصنيف: {category}",
            "words": state["words_to_guess"],
            "category": category, # ضفنا التصنيف
            "total_rounds": state.get("target_score", 4), # ضفنا إجمالي الجولات
            "current_round": 1 # ضفنا إن دي الجولة الأولى
        })
        await manager.broadcast_to_room(start_msg, room_id)
    # -----------------------------------------------------------
    
    try:
        while True:
            data = await websocket.receive_text()
            parsed_data = json.loads(data)
            parsed_data["sender"] = player_name
            
            await manager.broadcast_to_room(json.dumps(parsed_data), room_id)

            msg_type = parsed_data.get("type")

            # ------------------- المكالمة الصوتية (Voice) -------------------
            # ترشيحات الصوت وحالة المايك بنعديها للطرف التاني زي ما هي،
            # ومنلمسهاش في منطق اللعبة خالص عشان اللعب مايتغيرش.
            if msg_type in ("voice_signal", "voice_state"):
                continue

            # ------------------- ذكاء السيرفر (Game Logic & Cards) -------------------
            room_state = manager.rooms_state.get(room_id)

            if room_state:
                # التأكد من وجود سجل الكروت (احتياطي لو السيرفر عمل ريستارت)
                if "used_cards" not in room_state:
                    room_state["used_cards"] = {p: {"red_card": False, "green_card": False, "hints_count": 0} for p in room_state["players"]}

                # 1. لو اتبعتت رسالة شات (أو سؤال بصوت — نفس المسار بالظبط)
                if msg_type in ("chat", "voice_question"):
                    # هل اللاعب ده مجبر يكتب تلميح بسبب كارت الخصم؟
                    if room_state.get("turn_phase") == "give_hint":
                        room_state["green_card_active"] = False
                        next_player = manager.switch_turn(room_id) # نرجع الدور للخصم
                        room_state["turn_phase"] = "ask"
                        if next_player:
                            turn_msg = json.dumps({"type": "turn_update", "current_turn": next_player, "phase": "ask"})
                            await manager.broadcast_to_room(turn_msg, room_id)
                    else:
                        # ده سؤال عادي.. هل هو في وضع الهجوم الثلاثي؟
                        if room_state.get("red_card_questions", 0) > 0 and player_name == room_state.get("red_attacker"):
                            room_state["red_card_questions"] -= 1
                        
                        next_player = manager.switch_turn(room_id)
                        room_state["turn_phase"] = "answer" 
                        if next_player:
                            turn_msg = json.dumps({"type": "turn_update", "current_turn": next_player, "phase": "answer"})
                            await manager.broadcast_to_room(turn_msg, room_id)

                # 2. لو اللاعب داس على زرار أكشن
                elif msg_type == "action":
                    action = parsed_data.get("action")
                    
                    if action in ["yes", "no"]:
                        if room_state.get("red_card_questions", 0) > 0:
                            next_player = manager.switch_turn(room_id)
                            room_state["turn_phase"] = "ask"
                            turn_msg = json.dumps({"type": "turn_update", "current_turn": next_player, "phase": "ask"})
                            await manager.broadcast_to_room(turn_msg, room_id)
                        else:
                            room_state["turn_phase"] = "ask"
                            current_player = room_state["players"][room_state["turn_index"]]
                            turn_msg = json.dumps({"type": "turn_update", "current_turn": current_player, "phase": "ask"})
                            await manager.broadcast_to_room(turn_msg, room_id)

                    elif action in ["red_card", "green_card"]:
                        # نتأكد الأول إن الكارت ده متلعبش قبل كده في الجولة دي
                        if not room_state["used_cards"].get(player_name, {}).get(action):
                            # نحرق الكارت
                            room_state["used_cards"][player_name][action] = True
                            
                            # نبعت رسالة عشان الواجهة تقفل الزرار ده خالص
                            card_burn_msg = json.dumps({"type": "card_used", "player": player_name, "card": action})
                            await manager.broadcast_to_room(card_burn_msg, room_id)

                            if action == "red_card":
                                room_state["red_card_questions"] = 3
                                room_state["red_attacker"] = player_name
                            elif action == "green_card":
                                room_state["green_card_active"] = True
                                next_player = manager.switch_turn(room_id)
                                room_state["turn_phase"] = "give_hint" # نبعته لمرحلة التلميح
                                if next_player:
                                    turn_msg = json.dumps({"type": "turn_update", "current_turn": next_player, "phase": "give_hint"})
                                    await manager.broadcast_to_room(turn_msg, room_id)

                    #---------------------لو ضغطت على زرار التلميح-------------------------
                    elif action == "hint":
                        # نزود عداد التلميحات للاعب ده
                        room_state["used_cards"][player_name]["hints_count"] += 1
                        
                        # لو العداد وصل 3، نبعت أمر للواجهة تعتبر زرار التلميح كارت واتحرق
                        if room_state["used_cards"][player_name]["hints_count"] >= 3:
                            limit_msg = json.dumps({"type": "card_used", "player": player_name, "card": "hint"})
                            await manager.broadcast_to_room(limit_msg, room_id)
                            
                    elif action == "correct_answer":
                        winner, new_score = manager.add_score_to_opponent(room_id, player_name)
                        if winner:
                            target = room_state.get("target_score", 4)
                            if new_score >= target:
                                # الماتش خلص! نبعت رسالة النهاية بكل السكور
                                game_over_msg = json.dumps({
                                    "type": "game_over",
                                    "winner": winner,
                                    "loser": player_name,
                                    "winner_score": new_score,
                                    "loser_score": room_state["scores"][player_name],
                                    # التعديل هنا: بعتنا القاموس كله بدل كلمة واحدة عشان كل لاعب يشوف كلمته
                                    "final_words": room_state["words_to_guess"] 
                                })
                                await manager.broadcast_to_room(game_over_msg, room_id)
                            else:
                                # جولة جديدة
                                room_state["used_cards"] = {p: {"red_card": False, "green_card": False, "hints_count": 0} for p in room_state["players"]}
                                room_state["red_card_questions"] = 0
                                room_state["green_card_active"] = False
                                
                                winner_index = room_state["players"].index(winner)
                                room_state["turn_index"] = winner_index
                                room_state["turn_phase"] = "ask"
                                
                                # التعديل هنا: سحب تصنيف جديد مش متكرر
                                available_cats = [c for c in WORDS_DATABASE.keys() if c not in room_state.get("used_categories", [])]
                                if not available_cats: # لو التصنيفات كلها خلصت، نرجع نصفر الذاكرة
                                    room_state["used_categories"] = []
                                    available_cats = list(WORDS_DATABASE.keys())
                                
                                new_category = random.choice(available_cats)
                                room_state.setdefault("used_categories", []).append(new_category)
                                
                                new_secret_words = random.sample(WORDS_DATABASE[new_category], 2)
                                room_state["words_to_guess"] = {
                                    room_state["players"][0]: new_secret_words[0],
                                    room_state["players"][1]: new_secret_words[1]
                                }
                                
                                # بنحسب إحنا في الجولة الكام بناءً على نقط اللاعبين
                                current_round = room_state["scores"][room_state["players"][0]] + room_state["scores"][room_state["players"][1]] + 1
                                
                                score_msg = json.dumps({
                                    "type": "score_update",
                                    "winner": winner,
                                    "loser": player_name, 
                                    "score": new_score,
                                    "next_turn": winner,
                                    "phase": "ask",
                                    "category": new_category,
                                    "words": room_state["words_to_guess"],
                                    "current_round": current_round, # الجولة الجديدة
                                    "total_rounds": room_state.get("target_score", 4), # إجمالي الجولات
                                    "message": f"🎉 الجولة خلصت! التصنيف الجديد: {new_category}"
                                })
                                await manager.broadcast_to_room(score_msg, room_id)
            
    except WebSocketDisconnect:
        manager.disconnect(websocket, room_id, player_name)
        leave_msg = json.dumps({"type": "system", "message": f"❌ {player_name} خرج من الروم."})
        await manager.broadcast_to_room(leave_msg, room_id)
