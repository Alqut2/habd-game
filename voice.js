/* ================= هبد X هبد — الرسايل الصوتية =================
   بيستخدم زرار المايك اللي في اللعبة أصلاً (.mic-icon-btn) وبينزّله
   جنب زرار الإرسال. مفيش أي شريط جديد فوق الشاشة.
   الصفحة بتنادي ٣ حاجات بس:
     HabdVox.attach(websocket)            جوه onopen
     HabdVox.handleServerMessage(data)    بترجع true لو الرسالة بتاعت الصوت
     HabdVox.toggle()                     (الزرار بينده لوحده)
   ولو الملف مش موجود، اللعبة بتشتغل عادي جداً من غيره.
   ============================================================= */
(function () {
    'use strict';

    var MAX_RECORD_MS = 60000;          // أقصى طول للمقطع: دقيقة
    var MAX_UPLOAD_BYTES = 3 * 1024 * 1024;

    var V = {
        ws: null,
        roomId: null,
        playerName: null,
        btn: null,
        icon: null,
        toast: null,
        toastTimer: null,
        recorder: null,
        stream: null,
        chunks: [],
        recording: false,
        startedAt: 0,
        timer: null,
        seen: {},
        playing: null,
        playingUI: null,
        busy: false,
        inlineOriginal: null,
        discard: false,
        watcher: null
    };

    var MSG = {
        tap: 'اضغط المايك تسجل رسالة صوتية',
        starting: 'بنجهز المايك...',
        rec: 'بنسجل',
        uploading: 'بنرفع الرسالة...',
        sent: 'اتبعتت ✓',
        noRoom: 'استنى لحد ما تدخل الروم',
        denied: 'المتصفح رفض المايك. دوس على علامة القفل جنب اللينك وفعّل المايك، وبعدين دوس الزرار تاني',
        noMic: 'مفيش مايك على الجهاز ده',
        insecure: 'الصوت شغال على لينك https بس',
        unsupported: 'المتصفح ده مش بيسجل صوت',
        fail: 'الرسالة ماطلعتش، جرّب تاني',
        playFail: 'دوس تاني عشان تشغّل الرسالة',
        locked: 'المايك مقفول دلوقتي — بيشتغل لما يبقى دورك',
        cancelled: 'المقطع اتلغى لأن الدور اتغير'
    };

    var CSS = [
        /* الزرار: هو نفسه اللي في اللعبة، بس ظاهر ومتظبط */
        '.mic-icon-btn.vox-on{display:flex !important;align-items:center;justify-content:center;width:48px;height:48px;border-radius:50%;background:#fff0f0;border:2px solid #f8dcdd;padding:0;transition:background .2s,transform .15s;}',
        '.mic-icon-btn.vox-on span{margin:0 !important;font-size:24px !important;color:#b60e3d;}',
        '.mic-icon-btn.vox-on:active{transform:scale(.95);}',
        '.mic-icon-btn.vox-on:disabled{opacity:.5;cursor:not-allowed;box-shadow:none;}',
        '.mic-icon-btn.vox-on:disabled span{color:#b60e3d;}',
        '.mic-icon-btn.vox-rec{background:#b60e3d !important;border-color:#b60e3d !important;}',
        '.mic-icon-btn.vox-rec span{color:#fff !important;}',
        '.mic-icon-btn.vox-rec::after{content:"";position:absolute;inset:-4px;border-radius:50%;border:2px solid rgba(182,14,61,.45);animation:voxRing 1.2s ease-out infinite;}',
        '.mic-icon-btn{position:relative;}',
        '@keyframes voxRing{0%{transform:scale(.9);opacity:.9}100%{transform:scale(1.35);opacity:0}}',

        /* رسالة صوتية في الشات */
        '.vox-clip{display:flex;align-items:center;gap:10px;padding:7px 13px 7px 9px;border-radius:16px;margin-bottom:6px;width:fit-content;max-width:100%;min-width:178px;box-sizing:border-box;font-family:"Cairo",sans-serif;box-shadow:0 2px 6px rgba(182,14,61,.10);}',
        '.vox-clip.mine{background:#e8f5e9;color:#2e7d32;margin-right:auto;margin-left:0;}',
        '.vox-clip.theirs{background:#ffe4e1;color:#d81b60;}',
        '.vox-play{width:32px;height:32px;min-width:32px;border-radius:50%;border:none;display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0;color:#fff;box-shadow:0 2px 6px rgba(0,0,0,.12);transition:transform .15s;}',
        '.vox-play:active{transform:scale(.93);}',
        '.vox-clip.mine .vox-play{background:#2e7d32;}',
        '.vox-clip.theirs .vox-play{background:#d81b60;}',
        '.vox-play span{font-size:20px !important;font-variation-settings:"FILL" 1;line-height:1;}',
        '.vox-body{display:flex;flex-direction:column;gap:4px;flex:1 1 auto;min-width:0;}',
        '.vox-wave{display:flex;align-items:center;gap:2px;height:18px;}',
        '.vox-wave i{display:block;width:3px;border-radius:2px;background:currentColor;opacity:.32;transition:opacity .15s;}',
        '.vox-wave i.on{opacity:.95;}',
        '.vox-meta{display:flex;align-items:center;gap:6px;font-size:11px;font-weight:700;line-height:1;}',
        '.vox-len{letter-spacing:.4px;}',
        '.vox-who{opacity:.65;max-width:96px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
        '.vox-dot{opacity:.4;}',

        /* التنبيه القصير (مش بياخد مساحة في الصفحة) */
        '.vox-toast{position:fixed;left:50%;bottom:200px;transform:translateX(-50%);background:#fff0f0;border:2px solid #f8dcdd;color:#b60e3d;font-family:"Cairo",sans-serif;font-weight:700;font-size:12.5px;padding:8px 16px;border-radius:50px;box-shadow:0 8px 22px rgba(182,14,61,.20);z-index:9999;max-width:84vw;text-align:center;display:none;line-height:1.5;}',
        '.vox-toast.show{display:block;}',
        '.vox-toast.warn{background:#fdecea;border-color:#f6c9c4;color:#b3261e;}',
        '.vox-toast.ok{background:#eaf7ee;border-color:#c8e6c9;color:#1e8e5a;}'
    ].join('\n');

    // ===== أول حاجة بتحصل في الملف: الزرار يظهر وياخد شكله =====
    // قبل أي فحص للمتصفح وقبل أي اتصال بالسيرفر، عشان أي خطأ بعد كده
    // مايسيبش الزرار مخفي.
    try {
        ensureStyles();
        var earlyBtn = document.querySelector('.mic-icon-btn');
        if (earlyBtn) earlyBtn.classList.add('vox-on');
    } catch (e) { /* ولا حاجة: الصفحة واللعبة شغالين عادي */ }

    function supported() {
        return !!(window.MediaRecorder && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    }

    function secure() {
        return window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    }

    function pickMime() {
        var list = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
        for (var i = 0; i < list.length; i++) {
            try {
                if (window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(list[i])) return list[i];
            } catch (e) { }
        }
        return '';
    }

    // ---------------------------- الشكل ----------------------------
    function ensureStyles() {
        if (document.getElementById('vox-style')) return;
        var s = document.createElement('style');
        s.id = 'vox-style';
        s.textContent = CSS;
        document.head.appendChild(s);
    }

    function ensureToast() {
        if (V.toast) return V.toast;
        var t = document.createElement('div');
        t.className = 'vox-toast';
        t.dir = 'rtl';
        document.body.appendChild(t);
        V.toast = t;
        return t;
    }

    // حالة التسجيل بتظهر في نفس مكان الكتابة، من غير أي شريط زيادة
    function setInline(text) {
        var inp = document.getElementById('chat-input');
        if (!inp) return;
        if (V.inlineOriginal === null) V.inlineOriginal = inp.getAttribute('placeholder') || '';
        inp.setAttribute('placeholder', text);
    }

    function restoreInline() {
        var inp = document.getElementById('chat-input');
        if (!inp || V.inlineOriginal === null) return;
        inp.setAttribute('placeholder', V.inlineOriginal);
        V.inlineOriginal = null;
    }

    function say(text, tone, keepMs) {
        var t = ensureToast();
        t.textContent = text;
        t.className = 'vox-toast show' + (tone ? ' ' + tone : '');
        if (V.toastTimer) clearTimeout(V.toastTimer);
        if (keepMs !== 0) V.toastTimer = setTimeout(function () { t.className = 'vox-toast'; }, keepMs || 2600);
    }

    function hideToast() {
        if (V.toast) V.toast.className = 'vox-toast';
        if (V.toastTimer) { clearTimeout(V.toastTimer); V.toastTimer = null; }
    }

    // بياخد زرار المايك بتاع اللعبة نفسه، بيظهره، وبيحطه جنب زرار الإرسال
    function ensureMicButton() {
        if (V.btn) return V.btn;
        var bar = document.querySelector('.bottom-input-bar') ||
                  document.querySelector('#gameplay-screen .bottom-input-bar') ||
                  document.querySelector('#gameplay-screen');
        if (!bar) return null;

        var btn = bar.querySelector('.mic-icon-btn');
        var send = bar.querySelector('.send-icon-btn');

        if (!btn) {   // لو الكود القديم مش فيه الزرار، نعمله بنفس الكلاس
            btn = document.createElement('button');
            btn.className = 'mic-icon-btn';
            btn.innerHTML = '<span class="material-symbols-outlined">mic</span>';
        }

        btn.classList.add('vox-on');
        btn.setAttribute('aria-label', 'رسالة صوتية');
        btn.title = 'رسالة صوتية';
        btn.onclick = function (e) {
            if (e && e.preventDefault) e.preventDefault();
            toggle();
        };

        // نجيب الزرار جنب زرار الإرسال (في RTL: بعد الانبوت وقبل الإرسال)
        if (send && send.parentNode === bar) bar.insertBefore(btn, send);
        else if (btn.parentNode !== bar) bar.appendChild(btn);

        V.btn = btn;
        V.icon = btn.querySelector('span');
        watchSendButton();
        return btn;
    }

    // المايك بياخد نفس حالة زرار الإرسال بالظبط (disabled + نفس الشكل)
    function syncMicFromSend() {
        var send = document.getElementById('send-btn');
        if (!V.btn || !send) return;

        var off = !!send.disabled;
        if (V.btn.disabled !== off) V.btn.disabled = off;

        var op = send.style.opacity;
        V.btn.style.opacity = op ? op : (off ? '0.5' : '1');
        V.btn.style.cursor = off ? 'not-allowed' : 'pointer';
        V.btn.title = off ? 'المايك بيشتغل لما يبقى دورك' : 'رسالة صوتية';

        // لو الدور اتغير وهو بيسجل، بنوقف وبنلغي المقطع
        if (off && V.recording) {
            V.discard = true;
            stopRecording();
        }
    }

    function watchSendButton() {
        var send = document.getElementById('send-btn');
        if (!send || V.watcher) return;
        V.watcher = new MutationObserver(function () { syncMicFromSend(); });
        V.watcher.observe(send, { attributes: true, attributeFilter: ['disabled', 'style'] });
        syncMicFromSend();
    }

    function paint() {
        if (!V.btn) return;
        if (V.recording) {
            V.btn.classList.add('vox-rec');
            if (V.icon) V.icon.textContent = 'stop_circle';
        } else {
            V.btn.classList.remove('vox-rec');
            if (V.icon) V.icon.textContent = 'mic';
        }
    }

    // ---------------------------- التسجيل ----------------------------
    function fmt(ms) {
        var s = Math.max(0, Math.round(ms / 1000));
        return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
    }

    async function startRecording() {
        if (!supported()) { say(MSG.unsupported, 'warn', 5000); return; }
        if (!secure()) { say(MSG.insecure, 'warn', 5000); return; }
        if (!V.roomId) { say(MSG.noRoom, 'warn', 4000); return; }
        if (V.btn && V.btn.disabled) { say(MSG.locked, 'warn', 3500); return; }
        if (V.busy || V.recording) return;

        setInline(MSG.starting);
        try {
            V.stream = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
                video: false
            });
        } catch (err) {
            restoreInline();
            var name = (err && err.name) || '';
            if (name === 'NotAllowedError' || name === 'SecurityError') say(MSG.denied, 'warn', 7000);
            else if (name === 'NotFoundError' || name === 'OverconstrainedError') say(MSG.noMic, 'warn', 5000);
            else say(MSG.fail, 'warn', 4000);
            return;
        }

        var mime = pickMime();
        try {
            V.recorder = mime ? new MediaRecorder(V.stream, { mimeType: mime }) : new MediaRecorder(V.stream);
        } catch (e) {
            V.recorder = new MediaRecorder(V.stream);
        }
        V.chunks = [];
        V.recorder.ondataavailable = function (ev) { if (ev.data && ev.data.size) V.chunks.push(ev.data); };
        V.recorder.onstop = function () { finishRecording(); };
        V.recorder.start();

        V.recording = true;
        V.startedAt = Date.now();
        V.timer = setInterval(function () {
            var el = Date.now() - V.startedAt;
            setInline(MSG.rec + ' ' + fmt(el) + ' — دوس المايك تبعتها');
            if (el >= MAX_RECORD_MS) stopRecording();
        }, 300);
        setInline(MSG.rec + ' 0:00 — دوس المايك تبعتها');
        paint();
    }

    function stopRecording() {
        if (!V.recording || !V.recorder) return;
        V.recording = false;
        if (V.timer) { clearInterval(V.timer); V.timer = null; }
        try { V.recorder.stop(); } catch (e) { }
        paint();
    }

    function releaseStream() {
        if (V.stream) {
            V.stream.getTracks().forEach(function (t) { t.stop(); });
            V.stream = null;
        }
    }

    async function finishRecording() {
        var duration = Date.now() - V.startedAt;
        releaseStream();
        var blob = new Blob(V.chunks, { type: (V.recorder && V.recorder.mimeType) || 'audio/webm' });
        V.chunks = [];

        if (V.discard) {              // الدور اتغير في نص التسجيل
            V.discard = false;
            restoreInline();
            say(MSG.cancelled, 'warn', 3500);
            return;
        }
        if (!blob.size) { restoreInline(); say(MSG.fail, 'warn', 4000); return; }
        if (blob.size > MAX_UPLOAD_BYTES) { restoreInline(); say('الرسالة طويلة أوي', 'warn', 4000); return; }

        V.busy = true;
        setInline(MSG.uploading);
        try {
            var clip = await upload(blob, duration);
            renderClip(clip);
            sendAsQuestion(clip);          // نفس اللي بيحصل لما يتبعت سؤال نص
            setInline(MSG.sent);
            setTimeout(function () { if (!V.recording && !V.busy) restoreInline(); }, 1800);
        } catch (e) {
            restoreInline();
            say(MSG.fail, 'warn', 4500);
        }
        V.busy = false;
    }

    // بنبعت للسيرفر نفس مسار الرسالة النصية بالظبط، بس من غير نص
    // (السيرفر بيعاملها زي "chat" وبيقلب الدور ويفتح زراير الإجابة للخصم)
    function sendAsQuestion(clip) {
        if (!V.ws || V.ws.readyState !== 1) return;
        try {
            V.ws.send(JSON.stringify({
                type: 'voice_question',
                clip_id: clip && clip.id,
                message: '🎤 رسالة صوتية'
            }));
        } catch (e) { }
    }

    async function upload(blob, durationMs) {
        var fd = new FormData();
        var ext = blob.type.indexOf('mp4') >= 0 ? 'm4a' : 'webm';
        fd.append('file', blob, 'note.' + ext);
        fd.append('sender', V.playerName || 'لاعب');
        fd.append('duration_ms', String(Math.round(durationMs || 0)));
        var res = await fetch('/rooms/' + encodeURIComponent(V.roomId) + '/voice', { method: 'POST', body: fd });
        if (!res.ok) throw new Error('upload failed ' + res.status);
        return await res.json();
    }

    function toggle() {
        if (V.recording) stopRecording();
        else startRecording();
    }

    // ---------------------------- رسالة صوتية في الشات ----------------------------
    function clipUrl(clip) {
        return clip.url || ('/rooms/' + encodeURIComponent(V.roomId) + '/voice/' + clip.id);
    }

    function seed(str) {
        var h = 2166136261;
        for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = (h * 16777619) >>> 0; }
        return h;
    }

    function buildWave(clip) {
        var wave = document.createElement('div');
        wave.className = 'vox-wave';
        var n = 16, s = seed(clip.id || 'x');
        for (var i = 0; i < n; i++) {
            var bar = document.createElement('i');
            var v = ((s >>> (i % 24)) & 0xff) / 255;
            bar.style.height = Math.round(4 + v * 15) + 'px';
            wave.appendChild(bar);
        }
        return wave;
    }

    function renderClip(clip) {
        if (!clip || !clip.id || V.seen[clip.id]) return;
        V.seen[clip.id] = true;

        var mine = (clip.sender === V.playerName);
        var box = document.getElementById(mine ? 'my-chat' : 'opponent-chat');
        if (!box) return;

        var row = document.createElement('div');
        row.className = 'vox-clip ' + (mine ? 'mine' : 'theirs');
        row.dataset.clipId = clip.id;

        var play = document.createElement('button');
        play.type = 'button';
        play.className = 'vox-play';
        play.innerHTML = '<span class="material-symbols-outlined">play_arrow</span>';

        var body = document.createElement('div');
        body.className = 'vox-body';
        var wave = buildWave(clip);

        var meta = document.createElement('div');
        meta.className = 'vox-meta';
        var len = document.createElement('span');
        len.className = 'vox-len';
        len.textContent = clip.duration_ms ? fmt(clip.duration_ms) : 'صوت';
        meta.appendChild(len);
        if (!mine) {
            var dot = document.createElement('span');
            dot.className = 'vox-dot';
            dot.textContent = '•';
            var who = document.createElement('span');
            who.className = 'vox-who';
            who.textContent = clip.sender || 'الخصم';
            meta.appendChild(dot);
            meta.appendChild(who);
        }

        body.appendChild(wave);
        body.appendChild(meta);
        row.appendChild(play);
        row.appendChild(body);

        var ui = { row: row, play: play, wave: wave, len: len, bars: wave.children };
        play.onclick = function () { playClip(clip, ui); };

        box.appendChild(row);
        if (box.scrollHeight) box.scrollTop = box.scrollHeight;
    }

    function setBars(ui, fraction) {
        var n = ui.bars.length;
        var upto = Math.round(n * fraction);
        for (var i = 0; i < n; i++) ui.bars[i].className = (i < upto) ? 'on' : '';
    }

    function resetUI(ui) {
        ui.play.innerHTML = '<span class="material-symbols-outlined">play_arrow</span>';
        setBars(ui, 0);
    }

    function playClip(clip, ui) {
        if (V.playingUI === ui && V.playing) {      // وقف
            V.playing.pause();
            resetUI(ui);
            V.playing = null; V.playingUI = null;
            return;
        }
        if (V.playing) {
            V.playing.pause();
            if (V.playingUI) resetUI(V.playingUI);
        }

        var a = new Audio(clipUrl(clip));
        V.playing = a; V.playingUI = ui;
        ui.play.innerHTML = '<span class="material-symbols-outlined">pause</span>';

        a.onloadedmetadata = function () {
            if (isFinite(a.duration) && a.duration > 0) ui.len.textContent = fmt(a.duration * 1000);
        };
        a.ontimeupdate = function () {
            if (!a.duration) return;
            setBars(ui, a.currentTime / a.duration);
        };
        a.onended = function () {
            resetUI(ui);
            V.playing = null; V.playingUI = null;
        };
        var p = a.play();
        if (p && p.catch) p.catch(function () { say(MSG.playFail, 'warn', 3000); resetUI(ui); });
    }

    async function loadClips() {
        if (!V.roomId) return;
        try {
            var res = await fetch('/rooms/' + encodeURIComponent(V.roomId) + '/voice', { cache: 'no-store' });
            if (!res.ok) return;
            var data = await res.json();
            (data.clips || []).forEach(renderClip);
        } catch (e) { }
    }

    // ---------------------------- التوصيل باللعبة ----------------------------
    function attach(ws) {
      try {
        V.ws = ws;
        var url = ws.url || '';
        var m = url.match(/\/ws\/([^\/]+)\/([^\/?]+)/);
        if (m) {
            V.roomId = decodeURIComponent(m[1]);
            V.playerName = decodeURIComponent(m[2]);
        }
        ensureStyles();
        ensureToast();
        ensureMicButton();
        paint();
        loadClips();
      } catch (e) { /* اللعبة تكمل عادي */ }
    }

    function handleServerMessage(data) {
        if (!data || !data.type) return false;

        if (data.type === 'voice_note') {
            renderClip(data.clip);
            return true;
        }

        // رسالة السؤال الصوتي نفسها مش محتاجة تتعرض كنص، المقطع ظاهر مكانها
        if (data.type === 'voice_question') {
            if (data.clip_id && !V.seen[data.clip_id]) loadClips();
            return true;
        }

        // الجولة الجديدة بتمسح الشات، فبنرجّع المقاطع تاني بعد المسح
        if (data.type === 'score_update') {
            setTimeout(function () {
                V.seen = {};
                if (V.playing) { try { V.playing.pause(); } catch (e) { } V.playing = null; V.playingUI = null; }
                loadClips();
            }, 80);
            return false;
        }

        if (data.type === 'game_start') {
            loadClips();
            return false;
        }
        return false;
    }

    function debug() {
        var btn = V.btn;
        return {
            roomId: V.roomId,
            playerName: V.playerName,
            recording: V.recording,
            busy: V.busy,
            clipsRendered: Object.keys(V.seen).length,
            sendDisabled: (function () { var s = document.getElementById('send-btn'); return s ? !!s.disabled : null; })(),
            micDisabled: btn ? !!btn.disabled : null,
            micButton: btn ? { display: getComputedStyle(btn).display, visible: btn.offsetParent !== null, rect: btn.getBoundingClientRect().toJSON(), nextToSend: (function () {
                var s = document.querySelector('.bottom-input-bar .send-icon-btn');
                if (!s) return null;
                return Math.round(Math.abs(s.getBoundingClientRect().left - btn.getBoundingClientRect().right));
            })() } : null,
            topBarExists: !!document.getElementById('voice-bar'),
            toast: V.toast ? { text: V.toast.textContent, shown: V.toast.className.indexOf('show') >= 0 } : null,
            placeholder: (function () { var i = document.getElementById('chat-input'); return i ? i.getAttribute('placeholder') : null; })(),
            bubbles: Array.prototype.map.call(document.querySelectorAll('.vox-clip'), function (n) {
                var r = n.getBoundingClientRect();
                return { id: n.dataset.clipId, cls: n.className, w: Math.round(r.width), h: Math.round(r.height), text: n.innerText.replace(/\n/g, ' ') };
            }),
            opponentPanel: (function () {
                var p = document.getElementById('opponent-chat');
                if (!p) return null;
                var r = p.getBoundingClientRect();
                return { h: Math.round(r.height), w: Math.round(r.width) };
            })()
        };
    }

    // بنجهّز الزرار أول ما الصفحة تحمّل (قبل أي اتصال)، عشان يظهر حتى لو
    // حصلت مشكلة بعد كده أو المتصفح مش بيدعم التسجيل.
    function boot() {
        try {
            ensureStyles();
            ensureToast();
            ensureMicButton();
            paint();
        } catch (e) { /* مش هنوقف اللعبة بسبب الزرار */ }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }

    window.HabdVox = {
        attach: attach,
        handleServerMessage: handleServerMessage,
        toggle: toggle,
        start: startRecording,
        stop: stopRecording,
        debug: debug
    };
})();
