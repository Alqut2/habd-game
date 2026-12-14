/* ================= هبد X هبد — الرسايل الصوتية =================
   ملف مستقل عن اللعبة. الصفحة بتنادي ٣ حاجات بس:
     HabdVox.attach(websocket)            جوه onopen
     HabdVox.handleServerMessage(data)    أول ما توصل رسالة من السيرفر (بترجع true لو الرسالة بتاعت الصوت)
     HabdVox.toggle()                     زرار المايك
   ولو الملف مش موجود، اللعبة بتشتغل عادي جدًا من غيره.

   الطريقة: بنسجل من المايك، وبنرفع المقطع للسيرفر، والسيرفر بيحفظه في الروم
   وبيبعت إشعار للطرفين. اللي عنده مقطع بيشغله وقت ما يحب (مش بث مباشر).
   ============================================================= */
(function () {
    'use strict';

    var MAX_RECORD_MS = 60000;      // أقصى طول للمقطع الواحد: دقيقة
    var MAX_UPLOAD_BYTES = 3 * 1024 * 1024;

    var V = {
        ws: null,
        roomId: null,
        playerName: null,
        recorder: null,
        stream: null,
        chunks: [],
        recording: false,
        startedAt: 0,
        timer: null,
        clips: [],
        seen: {},
        playing: null,
        playingEl: null,
        bar: null,
        btn: null,
        icon: null,
        statusEl: null,
        lastError: '',
        busy: false
    };

    var MSG = {
        off: 'اضغط المايك تسجل رسالة صوتية',
        starting: 'بنجهز المايك...',
        rec: 'بنسجل',
        uploading: 'بنرفع الرسالة...',
        noRoom: 'استنى لحد ما تدخل الروم',
        denied: 'المتصفح رفض المايك. دوس على علامة القفل جنب اللينك وفعّل المايك، وبعدين دوس الزرار تاني',
        noMic: 'مفيش مايك على الجهاز ده',
        insecure: 'الصوت شغال على لينك https بس',
        unsupported: 'المتصفح ده مش بيسجل صوت',
        fail: 'الرسالة ماطلعتش، جرّب تاني'
    };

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
    function ensureUI() {
        if (V.bar) return;
        var screen = document.getElementById('gameplay-screen');
        if (!screen) return;

        var bar = document.createElement('div');
        bar.id = 'voice-bar';
        bar.dir = 'rtl';
        bar.style.cssText = [
            'display:flex', 'align-items:center', 'gap:10px',
            'background:#fff0f0', 'border:2px solid #f8dcdd', 'border-radius:50px',
            'padding:6px 10px', 'margin:8px 0'
        ].join(';');

        var btn = document.createElement('button');
        btn.id = 'voice-btn';
        btn.type = 'button';
        btn.title = 'رسالة صوتية';
        btn.style.cssText = [
            'background:transparent', 'border:none', 'padding:0', 'margin:0',
            'width:38px', 'height:38px', 'border-radius:50%', 'flex:0 0 auto',
            'display:flex', 'align-items:center', 'justify-content:center',
            'cursor:pointer', 'color:#b60e3d'
        ].join(';');
        btn.onclick = function (e) {
            if (e && e.preventDefault) e.preventDefault();
            toggle();
        };

        var icon = document.createElement('span');
        icon.id = 'voice-icon';
        icon.className = 'material-symbols-outlined';
        icon.textContent = 'mic';
        icon.style.cssText = 'font-size:26px;font-variation-settings:"FILL" 1;';
        btn.appendChild(icon);

        var status = document.createElement('div');
        status.id = 'voice-status';
        status.style.cssText = [
            'font-family:Cairo,sans-serif', 'font-size:12px', 'font-weight:700',
            'color:#b60e3d', 'line-height:1.4', 'flex:1 1 auto'
        ].join(';');
        status.textContent = MSG.off;

        bar.appendChild(btn);
        bar.appendChild(status);

        var scoreBar = screen.querySelector('.game-score-bar');
        if (scoreBar && scoreBar.parentNode) {
            scoreBar.parentNode.insertBefore(bar, scoreBar.nextSibling);
        } else {
            screen.insertBefore(bar, screen.firstChild);
        }

        V.bar = bar; V.btn = btn; V.icon = icon; V.statusEl = status;
    }

    function setStatus(text, tone) {
        if (!V.statusEl) return;
        V.statusEl.textContent = text;
        V.statusEl.style.color = (tone === 'warn') ? '#c0392b' : (tone === 'ok' ? '#1e8e5a' : '#b60e3d');
    }

    function paint() {
        if (!V.icon) return;
        if (V.recording) {
            V.icon.textContent = 'stop_circle';
            V.icon.style.color = '#e11d48';
            V.btn.style.background = 'rgba(225,29,72,0.14)';
        } else {
            V.icon.textContent = 'mic';
            V.icon.style.color = '#b60e3d';
            V.btn.style.background = 'transparent';
        }
        if (V.lastError) setStatus(V.lastError, 'warn');
    }

    // ---------------------------- التسجيل ----------------------------
    function fmt(ms) {
        var s = Math.max(0, Math.round(ms / 1000));
        return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
    }

    async function startRecording() {
        if (!supported()) { V.lastError = MSG.unsupported; paint(); return; }
        if (!secure()) { V.lastError = MSG.insecure; paint(); return; }
        if (!V.roomId) { V.lastError = MSG.noRoom; paint(); return; }
        if (V.busy) return;

        V.lastError = '';
        setStatus(MSG.starting);
        try {
            V.stream = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
                video: false
            });
        } catch (err) {
            var name = (err && err.name) || '';
            if (name === 'NotAllowedError' || name === 'SecurityError') V.lastError = MSG.denied;
            else if (name === 'NotFoundError' || name === 'OverconstrainedError') V.lastError = MSG.noMic;
            else V.lastError = MSG.fail;
            paint();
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
        V.lastError = '';
        V.timer = setInterval(function () {
            var el = Date.now() - V.startedAt;
            setStatus(MSG.rec + ' ' + fmt(el) + ' — اضغط تاني عشان تبعتها');
            if (el >= MAX_RECORD_MS) stopRecording();
        }, 300);
        setStatus(MSG.rec + ' 0:00 — اضغط تاني عشان تبعتها');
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
        if (!blob.size) { setStatus(MSG.fail, 'warn'); return; }
        if (blob.size > MAX_UPLOAD_BYTES) { setStatus('الرسالة طويلة أوي', 'warn'); return; }

        V.busy = true;
        setStatus(MSG.uploading);
        try {
            var clip = await upload(blob, duration);
            setStatus('اتبعتت ✓');
            renderClip(clip);   // بنحطها عندي على طول، والإشعار بيوصل للخصم
            setTimeout(function () { if (!V.lastError) setStatus(MSG.off); }, 2500);
        } catch (e) {
            V.lastError = MSG.fail;
            paint();
        }
        V.busy = false;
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

    // ---------------------------- عرض المقاطع ----------------------------
    function clipUrl(clip) {
        return clip.url || ('/rooms/' + encodeURIComponent(V.roomId) + '/voice/' + clip.id);
    }

    function renderClip(clip) {
        if (!clip || !clip.id || V.seen[clip.id]) return;
        V.seen[clip.id] = true;
        var mine = (clip.sender === V.playerName);
        var box = document.getElementById(mine ? 'my-chat' : 'opponent-chat');
        if (!box) return;

        var row = document.createElement('div');
        row.className = 'voice-note';
        row.dataset.clipId = clip.id;
        row.style.cssText = [
            'display:flex', 'align-items:center', 'gap:8px',
            'background:' + (mine ? '#ffe3e8' : '#eef1ff'),
            'border-radius:14px', 'padding:6px 10px', 'margin:6px 0',
            'font-family:Cairo,sans-serif'
        ].join(';');

        var play = document.createElement('button');
        play.type = 'button';
        play.className = 'voice-play';
        play.style.cssText = [
            'border:none', 'border-radius:50%', 'width:34px', 'height:34px',
            'background:#b60e3d', 'color:#fff', 'cursor:pointer', 'flex:0 0 auto',
            'display:flex', 'align-items:center', 'justify-content:center'
        ].join(';');
        play.innerHTML = '<span class="material-symbols-outlined" style="font-size:20px;">play_arrow</span>';

        var label = document.createElement('span');
        label.className = 'voice-len';
        label.style.cssText = 'font-size:12px;font-weight:700;color:#7a1030;';
        label.textContent = (clip.duration_ms ? fmt(clip.duration_ms) : 'صوت') + (mine ? '' : ' — ' + (clip.sender || 'الخصم'));

        play.onclick = function () { playClip(clip, play, label); };
        row.appendChild(play);
        row.appendChild(label);
        box.appendChild(row);
        if (box.parentNode && box.parentNode.scrollHeight) box.parentNode.scrollTop = box.parentNode.scrollHeight;
    }

    function playClip(clip, btn, label) {
        if (V.playingEl === btn && V.playing) {   // وقف
            V.playing.pause();
            V.playing = null;
            btn.innerHTML = '<span class="material-symbols-outlined" style="font-size:20px;">play_arrow</span>';
            return;
        }
        if (V.playing) {
            V.playing.pause();
            if (V.playingEl) V.playingEl.innerHTML = '<span class="material-symbols-outlined" style="font-size:20px;">play_arrow</span>';
        }
        var a = new Audio(clipUrl(clip));
        V.playing = a; V.playingEl = btn;
        btn.innerHTML = '<span class="material-symbols-outlined" style="font-size:20px;">pause</span>';
        a.onloadedmetadata = function () {
            if (isFinite(a.duration) && a.duration > 0) label.textContent = fmt(a.duration * 1000) + (clip.sender === V.playerName ? '' : ' — ' + (clip.sender || 'الخصم'));
        };
        a.onended = function () {
            btn.innerHTML = '<span class="material-symbols-outlined" style="font-size:20px;">play_arrow</span>';
            V.playing = null;
        };
        var p = a.play();
        if (p && p.catch) p.catch(function () { setStatus('دوس تاني عشان تشغّل الرسالة', 'warn'); });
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
        V.ws = ws;
        var url = ws.url || '';
        var m = url.match(/\/ws\/([^\/]+)\/([^\/?]+)/);
        if (m) {
            V.roomId = decodeURIComponent(m[1]);
            V.playerName = decodeURIComponent(m[2]);
        }
        ensureUI();
        paint();
        loadClips();
    }

    function handleServerMessage(data) {
        if (!data || !data.type) return false;
        if (data.type === 'voice_note') {
            renderClip(data.clip);
            return true;
        }
        if (data.type === 'game_start' || data.type === 'score_update') {
            loadClips();     // عشان أي مقاطع اتبعتت قبل ما نفتح الصفحة تظهر
            return false;    // واللعبة تتعامل مع الرسالة زي ما هي
        }
        return false;
    }

    // للتشخيص وقت التجربة (مش بيأثر على اللعب)
    function debug() {
        return {
            roomId: V.roomId,
            playerName: V.playerName,
            recording: V.recording,
            busy: V.busy,
            clipsRendered: Object.keys(V.seen).length,
            lastError: V.lastError,
            statusText: V.statusEl ? V.statusEl.textContent : null,
            bubbles: Array.prototype.map.call(document.querySelectorAll('.voice-note'), function (n) {
                return { id: n.dataset.clipId, text: n.innerText.trim() };
            })
        };
    }

    window.HabdVox = {
        attach: attach,
        handleServerMessage: handleServerMessage,
        toggle: toggle,
        start: startRecording,
        stop: stopRecording,
        debug: debug,
        clips: function () { return V.clips; }
    };
})();
