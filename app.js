// 無音カメラ — カメラ映像のフレームを静止画として保存する（シャッター音なし）
(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  // Safari 16.4+ の Audio Session API：'ambient' なら他アプリの音声を止めずに共存する
  function setAudioSession(type) {
    try { if (navigator.audioSession) navigator.audioSession.type = type; } catch {}
  }
  setAudioSession('ambient');

  const APP_VERSION = 27;
  // ================= 設定 =================
  const DEFAULTS = {
    saveMode: 'batch', saveTarget: 'auto', autoDelete: true, quality: '0.95', location: true, grid: false, level: false, mirror: false,
    videoRes: '1080', videoFps: '30', audio: true,
    aspect: '4:3', timer: 0, filter: 'none', flash: false, mode: 'photo', facing: 'back', lens: 'wide',
  };
  const S = Object.assign({}, DEFAULTS, (() => { try { return JSON.parse(localStorage.getItem('silentcam.settings')) || {}; } catch { return {}; } })());
  const saveSettings = () => { try { localStorage.setItem('silentcam.settings', JSON.stringify(S)); } catch {} };
  // v2: 画質の初期値を JPEG 95% に変更（旧版で自動保存された 100% も置き換える）
  if ((S.v || 1) < 2) { if (S.quality === '1') S.quality = '0.95'; S.v = 2; saveSettings(); }
  // v3: 保存方法の初期値を「ギャラリーにためて後で保存」に変更（旧版で保存された初期値も置き換える）
  if (S.v < 3) { S.saveMode = 'batch'; S.v = 3; saveSettings(); }

  // ================= フィルタ =================
  const FILTERS = [
    ['none', 'オリジナル', ''],
    ['vivid', 'ビビッド', 'saturate(1.35) contrast(1.08)'],
    ['vividWarm', 'ビビッド(暖)', 'saturate(1.3) contrast(1.08) sepia(0.18)'],
    ['vividCool', 'ビビッド(冷)', 'saturate(1.25) contrast(1.08) hue-rotate(-10deg) brightness(1.02)'],
    ['dramatic', 'ドラマチック', 'contrast(1.3) saturate(0.85) brightness(0.95)'],
    ['dramaticWarm', 'ドラマチック(暖)', 'contrast(1.3) saturate(0.9) sepia(0.22) brightness(0.95)'],
    ['dramaticCool', 'ドラマチック(冷)', 'contrast(1.3) saturate(0.85) hue-rotate(-14deg) brightness(0.95)'],
    ['mono', 'モノ', 'grayscale(1)'],
    ['silver', 'シルバートーン', 'grayscale(1) contrast(1.15) brightness(1.05)'],
    ['noir', 'ノアール', 'grayscale(1) contrast(1.6) brightness(0.9)'],
  ];
  const filterCss = (id) => (FILTERS.find((f) => f[0] === id) || FILTERS[0])[2];
  const CTX_FILTER = 'filter' in CanvasRenderingContext2D.prototype;

  // ctx.filter 非対応のSafari向け：CSSフィルタ関数を色行列に合成して画素処理
  function cssToMatrix(css) {
    let M = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]];
    const re = /([a-z-]+)\(([-\d.]+)(deg|%)?\)/g; let m;
    while ((m = re.exec(css))) {
      let a = parseFloat(m[2]); if (m[3] === '%') a /= 100;
      let op;
      if (m[1] === 'grayscale' || m[1] === 'sepia' || m[1] === 'saturate') {
        const g = 1 - a, s = a;
        op = m[1] === 'grayscale' ? [[.2126 + .7874 * g, .7152 - .7152 * g, .0722 - .0722 * g], [.2126 - .2126 * g, .7152 + .2848 * g, .0722 - .0722 * g], [.2126 - .2126 * g, .7152 - .7152 * g, .0722 + .9278 * g]]
          : m[1] === 'sepia' ? [[.393 + .607 * g, .769 - .769 * g, .189 - .189 * g], [.349 - .349 * g, .686 + .314 * g, .168 - .168 * g], [.272 - .272 * g, .534 - .534 * g, .131 + .869 * g]]
          : [[.213 + .787 * s, .715 - .715 * s, .072 - .072 * s], [.213 - .213 * s, .715 + .285 * s, .072 - .072 * s], [.213 - .213 * s, .715 - .715 * s, .072 + .928 * s]];
        op = op.map((r) => [...r, 0]);
      } else if (m[1] === 'hue-rotate') {
        const t = a * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
        op = [[.213 + c * .787 - s * .213, .715 - c * .715 - s * .715, .072 - c * .072 + s * .928, 0],
          [.213 - c * .213 + s * .143, .715 + c * .285 + s * .140, .072 - c * .072 - s * .283, 0],
          [.213 - c * .213 - s * .787, .715 - c * .715 + s * .715, .072 + c * .928 + s * .072, 0]];
      } else if (m[1] === 'brightness') {
        op = [[a, 0, 0, 0], [0, a, 0, 0], [0, 0, a, 0]];
      } else if (m[1] === 'contrast') {
        const o = .5 - .5 * a; op = [[a, 0, 0, o], [0, a, 0, o], [0, 0, a, o]];
      } else continue;
      const R = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
      for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 4; j++) {
          R[i][j] = op[i][0] * M[0][j] + op[i][1] * M[1][j] + op[i][2] * M[2][j] + (j === 3 ? op[i][3] : 0);
        }
      }
      M = R;
    }
    return M;
  }
  function applyMatrix(ctx, w, h, M) {
    const band = 256; // メモリ節約のため帯状に処理
    for (let y = 0; y < h; y += band) {
      const bh = Math.min(band, h - y);
      const img = ctx.getImageData(0, y, w, bh); const d = img.data;
      const o0 = M[0][3] * 255, o1 = M[1][3] * 255, o2 = M[2][3] * 255;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], g = d[i + 1], b = d[i + 2];
        d[i] = M[0][0] * r + M[0][1] * g + M[0][2] * b + o0;
        d[i + 1] = M[1][0] * r + M[1][1] * g + M[1][2] * b + o1;
        d[i + 2] = M[2][0] * r + M[2][1] * g + M[2][2] * b + o2;
      }
      ctx.putImageData(img, 0, y);
    }
  }

  // ================= IndexedDB =================
  const DB = {
    db: null, opening: null,
    // iOSはバックグラウンド移行時などにIndexedDB接続を勝手に閉じるため、閉じたら開き直す
    open() {
      if (this.db) return Promise.resolve(this.db);
      if (this.opening) return this.opening;
      this.opening = new Promise((res, rej) => {
        const r = indexedDB.open('silentcam', 2);
        r.onupgradeneeded = (e) => {
          const db = r.result;
          if (e.oldVersion < 1) { db.createObjectStore('items', { keyPath: 'id' }); db.createObjectStore('blobs'); }
          if (e.oldVersion < 2) db.createObjectStore('kv'); // 保存フォルダ（Android）の扱いを覚える
        };
        r.onsuccess = () => {
          const db = r.result;
          const drop = () => { if (this.db === db) this.db = null; };
          db.onclose = drop;
          db.onversionchange = () => { drop(); db.close(); };
          this.db = db; res(db);
        };
        r.onerror = () => rej(r.error);
        r.onblocked = () => rej(new Error('IndexedDB blocked'));
      }).finally(() => { this.opening = null; });
      return this.opening;
    },
    reset() { try { this.db && this.db.close(); } catch (_) {} this.db = null; },
    async run(stores, mode, fn) {
      for (let attempt = 0; ; attempt++) {
        const db = await this.open();
        let tx;
        try { tx = db.transaction(stores, mode); }
        catch (e) {
          // "The database connection is closing" 等 → 接続を作り直して1回だけ再試行
          if (attempt === 0 && (e.name === 'InvalidStateError' || /clos/i.test(e.message))) { this.reset(); continue; }
          throw e;
        }
        return new Promise((res, rej) => {
          let out;
          Promise.resolve(fn(tx, (v) => { out = v; })).catch(rej);
          tx.oncomplete = () => res(out); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('transaction aborted'));
        });
      }
    },
    add(meta, blob) { return this.run(['items', 'blobs'], 'readwrite', (tx) => { tx.objectStore('items').put(meta); tx.objectStore('blobs').put(blob, meta.id); }); },
    put(meta) { return this.run(['items'], 'readwrite', (tx) => { tx.objectStore('items').put(meta); }); },
    del(id) { return this.run(['items', 'blobs'], 'readwrite', (tx) => { tx.objectStore('items').delete(id); tx.objectStore('blobs').delete(id); }); },
    all() { return this.run(['items'], 'readonly', (tx, set) => { const r = tx.objectStore('items').getAll(); r.onsuccess = () => set(r.result); }); },
    kvGet(k) { return this.run(['kv'], 'readonly', (tx, set) => { const r = tx.objectStore('kv').get(k); r.onsuccess = () => set(r.result); }); },
    kvSet(k, v) { return this.run(['kv'], 'readwrite', (tx) => { if (v === undefined) tx.objectStore('kv').delete(k); else tx.objectStore('kv').put(v, k); }); },
    blob(id) { return this.run(['blobs'], 'readonly', (tx, set) => { const r = tx.objectStore('blobs').get(id); r.onsuccess = () => set(r.result); }); },
  };

  // ================= 要素 =================
  const video = $('#video'), finder = $('#finder'), shutter = $('#shutter');
  let stream = null, track = null, caps = {}, devices = [], zoom = 1, hwZoom = false;
  let busy = false, recorder = null, recChunks = [], recTimer = null, recStart = 0;
  let lastGeo = null, geoWatch = null;
  let items = []; const thumbUrls = new Map();
  let idSeq = 0;

  // ================= カメラ =================
  function classify(label) {
    const l = (label || '').toLowerCase();
    if (/前面|front|facetime|user/.test(l)) return 'front';
    if (/デュアル|トリプル|dual|triple/.test(l)) return null; // 仮想マルチカメラは使わない
    if (/超広角|ultra ?wide/.test(l)) return 'ultra';
    if (/望遠|telephoto/.test(l)) return 'tele';
    if (/背面|back|rear|environment/.test(l)) return 'wide';
    return null;
  }
  async function refreshDevices() {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      devices = list.filter((d) => d.kind === 'videoinput').map((d) => ({ id: d.deviceId, label: d.label, kind: classify(d.label) }));
    } catch { devices = []; }
  }
  function pickDeviceId() {
    const kind = S.facing === 'front' ? 'front' : (S.lens || 'wide');
    const torchD = kind === 'wide' && S.torchDev && devices.find((x) => x.id === S.torchDev);
    const d = torchD || devices.find((x) => x.kind === kind) || (S.facing !== 'front' && devices.find((x) => x.kind === 'wide'));
    return d ? d.id : null;
  }
  const isFront = () => {
    const fm = track && track.getSettings && track.getSettings().facingMode;
    return fm ? fm === 'user' : S.facing === 'front';
  };
  function stopStream() {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null; track = null;
  }

  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('このブラウザではカメラを使えません（HTTPSで開いているか確認してください）');
    }
    stopStream();
    const isVideo = S.mode === 'video';
    const v = {};
    if (isVideo) {
      const [w, h] = S.videoRes === '4k' ? [3840, 2160] : [1920, 1080];
      Object.assign(v, { width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: +S.videoFps } });
    } else {
      Object.assign(v, { width: { ideal: 4032 }, height: { ideal: 3024 } });
    }
    const facing = { facingMode: S.facing === 'front' ? 'user' : 'environment' };
    const devId = pickDeviceId();
    // マイクは録画中だけ使う（他のアプリの音楽などを止めないため）
    setAudioSession('ambient');
    const attempts = [];
    if (devId) attempts.push({ video: { ...v, deviceId: { exact: devId } }, audio: false });
    attempts.push({ video: { ...v, ...facing }, audio: false });
    // 端末によっては解像度指定で失敗するので、条件を緩めて再試行
    attempts.push({ video: facing, audio: false });
    attempts.push({ video: true, audio: false });
    let err;
    for (const c of attempts) {
      try { stream = await navigator.mediaDevices.getUserMedia(c); break; }
      catch (e) { err = e; if (e.name === 'NotAllowedError' || e.name === 'SecurityError') break; }
    }
    if (!stream) throw err;
    track = stream.getVideoTracks()[0];

    // 写真モードは取得可能な最大解像度まで引き上げる
    if (!isVideo && track.getCapabilities) {
      try {
        const c = track.getCapabilities(), s = track.getSettings();
        if (c.width && c.height && c.width.max * c.height.max > (s.width || 0) * (s.height || 0)) {
          await track.applyConstraints({ width: { ideal: c.width.max }, height: { ideal: c.height.max } });
        }
      } catch {}
    }
    caps = (track.getCapabilities && track.getCapabilities()) || {};
    hwZoom = !!(caps.zoom && caps.zoom.max > caps.zoom.min);
    zoom = hwZoom ? Math.max(1, caps.zoom.min) : 1;
    $('#focusBox').hidden = true; ev = 0;

    video.srcObject = stream;
    await new Promise((r) => { if (video.readyState >= 1 && video.videoWidth) r(); else video.onloadedmetadata = () => r(); });
    try { await video.play(); } catch {}
    // カメラ起動でWebKitが音声セッションを切り替えることがあるため、起動後にも共存モードを再設定
    if (S.mode === 'photo' || !recorder) { setAudioSession('ambient'); setTimeout(() => { if (!recorder) setAudioSession('ambient'); }, 600); }
    if (!devices.length || devices.every((d) => !d.label)) await refreshDevices();

    track.addEventListener('ended', () => { if (document.visibilityState === 'visible') restartSoon(); });
    if (S.flash && S.mode === 'video' && !isFront()) setTorch(true);
    // Androidは対応情報が遅れて出てくることがあるので少し後に読み直す
    setTimeout(() => { if (track && track.getCapabilities) { caps = track.getCapabilities() || caps; updateTopbar(); updateInfo(); } }, 1200);
    fitFinder(); applyPreview(); buildLensRow(); updateTopbar(); updateInfo();
  }
  let restartTimer = null;
  function restartSoon() {
    clearTimeout(restartTimer);
    restartTimer = setTimeout(() => startCamera().catch(showError), 300);
  }

  // ================= 横持ち対応 =================
  // 純正カメラのように、端末を横にしても画面レイアウトは縦のまま固定し、
  // 映像と倍率などの文字だけを回転させる（ブラウザが横画面に切り替えた分を打ち消す）
  let rotAngle = 0;
  function screenAngle() {
    let a = screen.orientation && typeof screen.orientation.angle === 'number' ? screen.orientation.angle
      : typeof window.orientation === 'number' ? window.orientation : 0;
    if (a === 270) a = -90;
    return a;
  }
  // 映像の逆回転量：ブラウザが映像も横向きにした場合だけ回す
  const videoRot = () => (rotAngle && video.videoWidth && video.videoWidth > video.videoHeight ? rotAngle : 0);
  function updateRotation() {
    const a = screenAngle();
    rotAngle = innerWidth > innerHeight && (a === 90 || a === -90) ? a : 0;
    const de = document.documentElement, b = document.body;
    de.classList.toggle('rot', !!rotAngle);
    de.classList.toggle('rot90', rotAngle === 90); de.classList.toggle('rotm90', rotAngle === -90);
    de.style.setProperty('--counter', `${rotAngle}deg`);
    if (rotAngle) {
      const W = innerWidth, H = innerHeight;
      b.style.width = `${H}px`; b.style.height = `${W}px`;
      b.style.transform = rotAngle === 90 ? `translateY(${H}px) rotate(-90deg)` : `translateX(${W}px) rotate(90deg)`;
    } else { b.style.width = b.style.height = b.style.transform = ''; }
    fitFinder(); applyPreview();
  }

  const portraitVideo = () => (video.videoWidth ? video.videoHeight > video.videoWidth : innerHeight > innerWidth);
  function targetRatio() { // ファインダー・保存画像の 幅/高さ
    if (S.mode === 'video') return video.videoWidth ? video.videoWidth / video.videoHeight : (portraitVideo() ? 9 / 16 : 16 / 9);
    const [a, b] = S.aspect.split(':').map(Number);
    return portraitVideo() ? b / a : a / b;
  }
  function fitFinder() {
    const st = $('#stage'); const W = st.clientWidth, H = st.clientHeight;
    const vr = videoRot(); const r = vr ? 1 / targetRatio() : targetRatio();
    let w = W, h = W / r; if (h > H) { h = H; w = H * r; }
    finder.style.width = `${Math.floor(w)}px`; finder.style.height = `${Math.floor(h)}px`;
    // 横持ち時は映像だけを逆回転させるので、映像の縦横を入れ替えて中央に置く
    video.classList.toggle('rot', !!vr);
    video.style.width = vr ? `${Math.floor(h)}px` : ''; video.style.height = vr ? `${Math.floor(w)}px` : '';
  }
  function applyPreview() {
    const m = isFront() ? -1 : 1; const z = hwZoom ? 1 : zoom;
    const vr = videoRot();
    video.style.transform = `${vr ? `translate(-50%, -50%) rotate(${vr}deg) ` : ''}scale(${m * z}, ${z})`;
    video.style.filter = S.mode === 'photo' ? photoFilterCss() : '';
    const badge = $('#zoomBadge');
    const shown = hwZoom ? zoom : zoom;
    badge.textContent = `${shown.toFixed(1)}×`;
    badge.hidden = Math.abs(shown - 1) < 0.05;
  }

  // 端末のズーム上限（ハード対応なら端末の上限、なければ切り抜きで10×まで）
  const DIGITAL_MAX = 8;
  const maxZoom = () => (hwZoom ? Math.min(caps.zoom.max, 15) : DIGITAL_MAX);
  // ================= 8・9: タップでピント／明るさ =================
  let ev = 0, focusHideTimer = 0, evRaf = 0;
  const hwEV = () => !!(caps.exposureCompensation && caps.exposureCompensation.max > caps.exposureCompensation.min);
  const hwFocus = () => !!(caps.focusMode && caps.focusMode.length);
  // 明るさ：カメラが対応していればハードで、なければ写真だけソフト補正（録画には反映できない）
  const evAvailable = () => hwEV() || S.mode === 'photo';
  const evRange = () => (hwEV() ? [Math.max(caps.exposureCompensation.min, -2), Math.min(caps.exposureCompensation.max, 2)] : [-2, 2]);
  const softBrightness = () => (!hwEV() && S.mode === 'photo' && ev ? Math.pow(2, ev * 0.6) : 1);
  function photoFilterCss() {
    const f = filterCss(S.filter); const b = softBrightness();
    return b === 1 ? f : `${f ? f + ' ' : ''}brightness(${b.toFixed(3)})`;
  }
  function setEV(v) {
    const [lo, hi] = evRange();
    ev = Math.round(clamp(v, lo, hi) * 10) / 10;
    const box = $('#focusBox');
    box.querySelector('.sun').style.top = `${49 - (ev / Math.max(-lo, hi)) * 60}px`;
    box.querySelector('.evVal').textContent = ev ? `${ev > 0 ? '+' : ''}${ev.toFixed(1)}` : '';
    if (hwEV()) {
      if (!evRaf) evRaf = requestAnimationFrame(async () => {
        evRaf = 0; try { await track.applyConstraints({ advanced: [{ exposureCompensation: ev }] }); } catch {}
      });
    } else applyPreview();
  }
  function resetFocusEV() {
    clearTimeout(focusHideTimer); $('#focusBox').hidden = true;
    if (ev) { ev = 0; if (hwEV() && track) track.applyConstraints({ advanced: [{ exposureCompensation: 0 }] }).catch(() => {}); }
  }
  // ファインダー上の点（端末基準の座標）→ 映像フレーム上の正規化座標
  function finderToVideo(ox, oy) {
    const fw = finder.clientWidth, fh = finder.clientHeight, vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !fw) return null;
    const u = ox / fw, v = oy / fh, vr = videoRot();
    let x = u, y = v, bw = fw, bh = fh;
    if (vr === 90) { x = v; y = 1 - u; bw = fh; bh = fw; } else if (vr === -90) { x = 1 - v; y = u; bw = fh; bh = fw; }
    if (isFront()) x = 1 - x;
    const sc = Math.max(bw / vw, bh / vh) * (hwZoom ? 1 : zoom);
    return { x: clamp(((x - 0.5) * bw) / sc / vw + 0.5, 0, 1), y: clamp(((y - 0.5) * bh) / sc / vh + 0.5, 0, 1) };
  }
  // 画面上の指の位置 → ファインダー内の端末基準の座標（横持ち回転も考慮）
  function finderPoint(cx, cy) {
    const r = finder.getBoundingClientRect();
    if (rotAngle === 90) return { x: r.bottom - cy, y: cx - r.left };
    if (rotAngle === -90) return { x: cy - r.top, y: r.right - cx };
    return { x: cx - r.left, y: cy - r.top };
  }
  function screenToDeviceDelta(dx, dy) {
    if (rotAngle === 90) return { dx: -dy, dy: dx };
    if (rotAngle === -90) return { dx: dy, dy: -dx };
    return { dx, dy };
  }
  function keepFocusBox() { clearTimeout(focusHideTimer); focusHideTimer = setTimeout(() => { $('#focusBox').hidden = true; }, 3500); }
  async function tapFocus(pt) {
    const box = $('#focusBox');
    box.style.left = `${pt.x}px`; box.style.top = `${pt.y}px`;
    box.classList.toggle('noev', !evAvailable());
    const sq = box.querySelector('.sq'); sq.style.animation = 'none'; void sq.offsetWidth; sq.style.animation = '';
    box.hidden = false; setEV(0); keepFocusBox();
    const p = finderToVideo(pt.x, pt.y);
    if (!track || !p) return;
    const adv = [{ pointsOfInterest: [p] }];
    if (caps.focusMode && caps.focusMode.includes('single-shot')) adv[0].focusMode = 'single-shot';
    try { await track.applyConstraints({ advanced: adv }); } catch {}
  }
  (() => {
    const ptrs = new Set(); let pd = null;
    finder.addEventListener('pointerdown', (e) => {
      ptrs.add(e.pointerId);
      if (ptrs.size > 1) { pd = null; return; }
      pd = { x: e.clientX, y: e.clientY, mode: null, ev0: ev };
    });
    finder.addEventListener('pointermove', (e) => {
      if (!pd || ptrs.size > 1) return;
      const d = screenToDeviceDelta(e.clientX - pd.x, e.clientY - pd.y);
      if (!pd.mode && Math.hypot(d.dx, d.dy) > 10) pd.mode = !$('#focusBox').hidden && evAvailable() && Math.abs(d.dy) > Math.abs(d.dx) ? 'ev' : 'none';
      if (pd.mode === 'ev') { setEV(pd.ev0 - d.dy / 60); keepFocusBox(); }
    });
    const end = (e) => {
      ptrs.delete(e.pointerId);
      if (pd && !pd.mode && e.type === 'pointerup') tapFocus(finderPoint(pd.x, pd.y));
      pd = null;
    };
    finder.addEventListener('pointerup', end);
    finder.addEventListener('pointercancel', end);
  })();

  let zoomPending = null, zoomRaf = 0;
  function setZoom(z) {
    if (hwZoom) {
      zoom = clamp(z, caps.zoom.min, maxZoom());
      zoomPending = zoom;
      if (!zoomRaf) {
        zoomRaf = requestAnimationFrame(async () => {
          zoomRaf = 0; const val = zoomPending;
          try { await track.applyConstraints({ advanced: [{ zoom: val }] }); } catch {}
        });
      }
    } else {
      zoom = S.mode === 'video' ? 1 : clamp(z, 1, maxZoom());
    }
    applyPreview(); markLens();
  }

  // Androidのブラウザはライト対応(torch)を後から報告したり報告しなかったりするので、
  // 報告がなくても試してみる。失敗したら false を返す
  let torchErr = '', photoCapsReady = null;
  async function setTorch(on) {
    if (!track) return false;
    // Android Chromeは ImageCapture で写真機能を初期化するまでライト制御が効かない端末がある
    if (window.ImageCapture && photoCapsReady !== track) {
      try { await new ImageCapture(track).getPhotoCapabilities(); } catch {}
      photoCapsReady = track;
      caps = (track.getCapabilities && track.getCapabilities()) || caps;
    }
    for (let i = 0; i < 2; i++) {
      try {
        await track.applyConstraints({ advanced: [{ torch: on }] });
        const st = track.getSettings ? track.getSettings() : {};
        if (!on || st.torch === undefined || st.torch === true) { torchErr = ''; return true; }
        torchErr = 'settings.torch=false';
      } catch (e) { torchErr = `${e.name}: ${e.message}`; }
      await sleep(400);
    }
    return false;
  }
  // 今のカメラでライトが使えないとき、ライト付きの背面カメラを探して切り替える
  async function findTorchCamera() {
    await refreshDevices();
    const backs = devices.filter((d) => d.kind && d.kind !== 'front');
    const cur = track && track.getSettings && track.getSettings().deviceId;
    for (const d of backs) {
      if (d.id === cur) continue;
      stopStream();
      let s;
      try {
        s = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: d.id } }, audio: false });
        const t = s.getVideoTracks()[0];
        if (window.ImageCapture) { try { await new ImageCapture(t).getPhotoCapabilities(); } catch {} }
        const c = t.getCapabilities ? t.getCapabilities() : {};
        if (c.torch) { s.getTracks().forEach((x) => x.stop()); return d.id; }
      } catch {}
      if (s) s.getTracks().forEach((x) => x.stop());
    }
    return null;
  }
  async function ensureTorch() {
    if (await setTorch(true)) return true;
    if (caps.torch) return false;
    showToast(null, 'ライト付きのカメラを探しています…');
    const id = await findTorchCamera();
    if (id) { S.torchDev = id; S.lens = 'wide'; saveSettings(); await startCamera(); hideToast(); return setTorch(true); }
    await startCamera();
    return false;
  }
  // 背面カメラでは常にフラッシュボタンを出す（前面は画面フラッシュ。ビデオ時の前面は不可）
  const flashAvailable = () => (isFront() ? S.mode === 'photo' : (!!caps.torch || !S.noTorch));

  // ================= UI: 上部・レンズ =================
  function updateTopbar() {
    const fa = flashAvailable();
    $('#btnFlash').hidden = !fa;
    $('#btnFlash').classList.toggle('on', S.flash);
    $('#flashLabel').textContent = S.flash ? (S.mode === 'video' ? 'ライト' : 'オン') : 'オフ';
    $('#btnTimer').hidden = S.mode !== 'photo';
    $('#btnTimer').classList.toggle('on', !!S.timer);
    $('#timerLabel').textContent = S.timer ? `${S.timer}秒` : 'オフ';
    $('#btnAspect').hidden = S.mode !== 'photo';
    $('#aspectLabel').textContent = S.aspect;
    $('#btnFilter').hidden = S.mode !== 'photo';
    $('#btnFilter').classList.toggle('on', S.filter !== 'none');
    if (S.mode !== 'photo') $('#filterStrip').hidden = true;
    $('#grid').hidden = !S.grid;
    $$('#modeRow button').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.mode));
    shutter.classList.toggle('video', S.mode === 'video');
    setLocBadge();
  }

  function buildLensRow() {
    const row = $('#lensRow'); row.innerHTML = '';
    const add = (label, fn, key) => { const b = document.createElement('button'); b.textContent = label; b.dataset.key = key; b.onclick = fn; row.appendChild(b); };
    if (!isFront()) {
      const kinds = new Set(devices.map((d) => d.kind));
      if (kinds.has('ultra')) add('0.5×', () => switchLens('ultra'), 'ultra');
      add('1×', () => (S.lens === 'wide' ? setZoom(1) : switchLens('wide')), 'wide');
      if (S.mode === 'photo' || hwZoom) {
        // 実レンズ以外の倍率はデジタル拡大で画質が落ちるため、ボタンは2×だけにする
        const max = maxZoom();
        for (const z of [2]) {
          if (z <= max + 0.01) add(`${z}×`, () => { if (S.lens !== 'wide') switchLens('wide', z); else setZoom(z); }, `z${z}`);
        }
      }
      if (kinds.has('tele')) add('望遠', () => switchLens('tele'), 'tele');
    }
    markLens();
  }
  function markLens() {
    $$('#lensRow button').forEach((b) => {
      const k = b.dataset.key;
      const on = /^z\d+$/.test(k) ? S.lens === 'wide' && Math.abs(zoom - +k.slice(1)) < 0.05
        : k === S.lens && (k !== 'wide' || Math.abs(zoom - 1) < 0.05);
      b.classList.toggle('on', on);
    });
  }
  async function switchLens(kind, z) {
    if (recorder) return;
    if (S.lens !== kind) { S.lens = kind; saveSettings(); await startCamera().catch(showError); }
    if (z) setZoom(z); else setZoom(hwZoom ? Math.max(1, caps.zoom.min) : 1);
  }

  function buildFilterStrip() {
    const st = $('#filterStrip'); st.innerHTML = '';
    for (const [id, name, css] of FILTERS) {
      const b = document.createElement('button');
      b.innerHTML = `<span class="sw" style="filter:${css}"></span>${name}`;
      b.classList.toggle('on', S.filter === id);
      b.onclick = () => { S.filter = id; saveSettings(); buildFilterStrip(); applyPreview(); updateTopbar(); };
      st.appendChild(b);
    }
  }

  // ================= 位置情報 =================
  function setLocBadge() {
    const b = $('#locBadge');
    b.className = 'badge ' + (!S.location ? 'off' : lastGeo && Date.now() - lastGeo.time < 120000 ? 'ok' : geoDenied ? 'err' : 'wait');
  }
  let geoDenied = false;
  function startGeo() {
    stopGeo();
    if (!S.location || !navigator.geolocation) { setLocBadge(); return; }
    geoWatch = navigator.geolocation.watchPosition((p) => {
      geoDenied = false;
      lastGeo = { lat: p.coords.latitude, lon: p.coords.longitude, alt: p.coords.altitude, acc: p.coords.accuracy, time: p.timestamp || Date.now() };
      setLocBadge();
    }, (e) => { if (e.code === 1) geoDenied = true; setLocBadge(); }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
    setLocBadge();
  }
  function stopGeo() { if (geoWatch != null) navigator.geolocation.clearWatch(geoWatch); geoWatch = null; }
  const currentGeo = () => (S.location && lastGeo && Date.now() - lastGeo.time < 120000 ? lastGeo : null);

  // ================= 水平器 =================
  let levelOn = false, levelAngle = 0;
  async function enableLevel() {
    try {
      if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
        const r = await DeviceMotionEvent.requestPermission();
        if (r !== 'granted') throw new Error('denied');
      }
      if (!levelOn) addEventListener('devicemotion', onMotion);
      levelOn = true;
    } catch {
      S.level = false; saveSettings(); $('#setLevel').checked = false;
      showToast(null, '水平器にはモーションへのアクセス許可が必要です');
    }
  }
  function disableLevel() { removeEventListener('devicemotion', onMotion); levelOn = false; $('#level').hidden = true; }
  function onMotion(e) {
    const g = e.accelerationIncludingGravity; if (!g || g.x == null) return;
    const n = Math.hypot(g.x, g.y, g.z) || 9.8;
    if (Math.abs(g.z) / n > 0.85) { $('#level').hidden = true; return; } // 平置きでは非表示
    const a = Math.atan2(g.x, g.y) * 180 / Math.PI;
    let dev = ((a % 90) + 90 + 45) % 90 - 45;
    levelAngle = levelAngle * 0.7 + dev * 0.3;
    const line = $('#levelLine');
    line.style.transform = `rotate(${levelAngle}deg)`;
    line.classList.toggle('flat', Math.abs(levelAngle) < 1);
    $('#level').hidden = false;
  }

  // ================= 撮影 =================
  let canvas = null, ctx = null, P3 = false;
  function getCanvas(w, h) {
    if (!canvas) {
      canvas = document.createElement('canvas');
      try { ctx = canvas.getContext('2d', { colorSpace: 'display-p3' }); P3 = !!ctx && ctx.getContextAttributes && ctx.getContextAttributes().colorSpace === 'display-p3'; } catch { ctx = null; }
      if (!ctx) ctx = canvas.getContext('2d');
    }
    canvas.width = w; canvas.height = h;
    return ctx;
  }
  const toBlob = (c, type, q) => new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('画像の生成に失敗しました'))), type, q));
  async function makeThumb(src, sw, sh, mirror) {
    const s = 240 / Math.max(sw, sh);
    const c = document.createElement('canvas'); c.width = Math.round(sw * s); c.height = Math.round(sh * s);
    const x = c.getContext('2d');
    if (mirror) { x.translate(c.width, 0); x.scale(-1, 1); }
    x.drawImage(src, 0, 0, sw, sh, 0, 0, c.width, c.height);
    return toBlob(c, 'image/jpeg', 0.7);
  }

  async function capturePhoto() {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw) throw new Error('カメラの準備ができていません');
    const r = targetRatio();
    let sw = vw, sh = vh;
    if (sw / sh > r) sw = sh * r; else sh = sw / r;
    const z = hwZoom ? 1 : zoom; sw /= z; sh /= z;
    const sx = (vw - sw) / 2, sy = (vh - sh) / 2;
    const w = Math.round(sw), h = Math.round(sh);
    const c = getCanvas(w, h);
    const css = photoFilterCss();
    c.save();
    if (isFront() && S.mirror) { c.translate(w, 0); c.scale(-1, 1); }
    if (css && CTX_FILTER) c.filter = css;
    c.drawImage(video, sx, sy, sw, sh, 0, 0, w, h);
    c.restore();
    if (css && !CTX_FILTER) applyMatrix(c, w, h, cssToMatrix(css));
    const date = new Date();
    const thumb = await makeThumb(canvas, w, h, false);
    let blob, mime, ext;
    if (S.quality === 'png') {
      blob = await toBlob(canvas, 'image/png'); mime = 'image/png'; ext = 'png';
    } else {
      blob = await toBlob(canvas, 'image/jpeg', +S.quality); mime = 'image/jpeg'; ext = 'jpg';
      blob = await Exif.addExif(blob, { date, width: w, height: h, gps: currentGeo(), software: 'SilentCam' });
    }
    return { blob, thumb, date, mime, ext, w, h };
  }

  async function preFlash() {
    if (isFront()) { $('#screenFlash').classList.add('on'); await sleep(450); }
    else { await setTorch(true); await sleep(900); }
  }
  async function postFlash() {
    if (isFront()) $('#screenFlash').classList.remove('on');
    else await setTorch(false);
  }
  function blink() { const b = $('#blink'); b.classList.remove('go'); void b.offsetWidth; b.classList.add('go'); }

  async function countdown(sec) {
    const el = $('#countdown'); el.hidden = false;
    for (let i = sec; i > 0; i--) { el.textContent = i; await sleep(1000); }
    el.hidden = true;
  }

  async function shootOnce({ allowAutoShare }) {
    const flash = S.flash && flashAvailable();
    if (flash) await preFlash();
    let shot;
    try { shot = await capturePhoto(); } finally { if (flash) await postFlash(); }
    blink();
    const item = await storeItem('photo', shot);
    if (S.saveMode === 'each' && allowAutoShare !== null) offerSave([item], allowAutoShare);
    return item;
  }

  async function takePhoto() {
    if (busy) return; busy = true; shutter.classList.add('busy');
    try {
      if (S.timer) await countdown(S.timer);
      await shootOnce({ allowAutoShare: !S.timer });
    } catch (e) { showError(e); } finally { busy = false; shutter.classList.remove('busy'); }
  }

  // 長押しで連写
  let pressTimer = null, bursting = false, holding = false;
  async function burst() {
    if (busy) return; busy = true; bursting = true;
    const shot = []; const bc = $('#burstCount'); bc.hidden = false; bc.textContent = '0';
    try {
      while (holding && shot.length < 100) {
        shot.push(await shootOnce({ allowAutoShare: null }));
        bc.textContent = String(shot.length);
      }
    } catch (e) { showError(e); }
    finally {
      busy = false; bursting = false; setTimeout(() => { bc.hidden = true; }, 600);
      if (shot.length && S.saveMode === 'each') offerSave(shot, false);
    }
  }
  shutter.addEventListener('contextmenu', (e) => e.preventDefault());
  shutter.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (S.mode !== 'photo') return;
    holding = true;
    pressTimer = setTimeout(() => { pressTimer = null; if (holding && !S.timer) burst(); }, 400);
  });
  const release = (e) => {
    if (S.mode !== 'photo') return;
    const wasHold = !pressTimer;
    holding = false;
    if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
    if (e.type === 'pointerup' && (!wasHold || S.timer) && !bursting) takePhoto();
  };
  shutter.addEventListener('pointerup', release);
  shutter.addEventListener('pointercancel', release);
  shutter.addEventListener('click', () => { if (S.mode === 'video') toggleRecording(); });

  // ================= 録画 =================
  // 対応端末ではHEVC(H.265)を優先し、非対応ならH.264
  const MIME_CANDIDATES = [
    'video/mp4;codecs="hvc1,mp4a.40.2"', 'video/mp4;codecs=hvc1', 'video/mp4;codecs=hev1',
    'video/mp4;codecs="avc1,mp4a.40.2"', 'video/mp4;codecs=avc1', 'video/mp4',
    'video/webm;codecs=vp9,opus', 'video/webm',
  ];
  const isHevc = (m) => /hvc1|hev1/.test(m || '');
  function supportedMimes() {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return [];
    return MIME_CANDIDATES.filter((t) => { try { return MediaRecorder.isTypeSupported(t); } catch { return false; } });
  }
  const pickMime = () => supportedMimes()[0] || '';
  function codecLabel(m) {
    if (!m) return '非対応';
    if (isHevc(m)) return 'HEVC (H.265) / MP4';
    if (/avc1|mp4/.test(m)) return 'H.264 / MP4';
    return m;
  }
  function videoBitrate(hevc) {
    const k4 = S.videoRes === '4k', fps60 = +S.videoFps >= 60;
    const base = hevc ? (k4 ? 30e6 : 10e6) : (k4 ? 40e6 : 16e6); // HEVCは同等画質を低ビットレートで
    return fps60 ? base * 1.5 : base;
  }
  let micStream = null, recStarting = false;
  function releaseMic() {
    if (micStream) micStream.getTracks().forEach((t) => t.stop());
    micStream = null;
    setAudioSession('ambient');
  }
  async function toggleRecording() {
    if (recorder) { recorder.stop(); return; }
    if (!window.MediaRecorder) { showError(new Error('このブラウザは録画に対応していません')); return; }
    if (!stream || recStarting) return;
    recStarting = true;
    // 音声ありの場合だけ、録画開始時にマイクを起動（この間は他アプリの音声が止まる：純正カメラと同じ挙動）
    micStream = null;
    if (S.audio) {
      setAudioSession('play-and-record');
      try { micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false }); }
      catch { setAudioSession('ambient'); showToast(null, 'マイクが使えないため音声なしで録画します'); }
    }
    const recStream = new MediaStream([...stream.getVideoTracks(), ...(micStream ? micStream.getAudioTracks() : [])]);
    const cands = supportedMimes(); if (!cands.length) cands.push('');
    let mime = '';
    for (const m of cands) {
      const opts = { videoBitsPerSecond: videoBitrate(isHevc(m)), audioBitsPerSecond: 160e3 };
      if (m) opts.mimeType = m;
      try { recorder = new MediaRecorder(recStream, opts); mime = m; break; } catch (e) { recorder = null; }
    }
    recStarting = false;
    if (!recorder) { releaseMic(); showError(new Error('録画を開始できませんでした')); return; }
    recChunks = [];
    const vw = video.videoWidth, vh = video.videoHeight;
    const thumbP = makeThumb(video, vw, vh, isFront());
    const date = new Date();
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
    recorder.onstop = async () => {
      const type = (recorder.mimeType || mime || 'video/mp4').split(';')[0];
      const blob = new Blob(recChunks, { type }); recChunks = [];
      recorder = null; releaseMic(); clearInterval(recTimer); $('#recTime').hidden = true;
      shutter.classList.remove('rec'); setRecordingUI(false);
      if (!blob.size) { showError(new Error('録画データが空でした')); return; }
      const item = await storeItem('video', { blob, thumb: await thumbP, date, mime: type, ext: type.includes('webm') ? 'webm' : 'mp4', w: vw, h: vh });
      if (S.saveMode === 'each') offerSave([item], true);
    };
    recorder.start(1000);
    recStart = Date.now(); recPausedAt = 0;
    shutter.classList.add('rec'); setRecordingUI(true);
    const rt = $('#recTime'); rt.hidden = false; rt.textContent = '00:00';
    recTimer = setInterval(() => {
      const s = Math.floor(((recPausedAt || Date.now()) - recStart) / 1000);
      rt.textContent = `${s >= 3600 ? Math.floor(s / 3600) + ':' : ''}${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    }, 250);
  }
  let recPausedAt = 0;
  $('#btnPause').onclick = () => {
    if (!recorder) return;
    try {
      if (recorder.state === 'recording') { recorder.pause(); recPausedAt = Date.now(); }
      else if (recorder.state === 'paused') { recorder.resume(); recStart += Date.now() - recPausedAt; recPausedAt = 0; }
    } catch (e) { showError(e); }
    const paused = !!recPausedAt;
    $('#btnPause').classList.toggle('paused', paused);
    $('#btnPause').setAttribute('aria-label', paused ? '再開' : '一時停止');
    $('#recTime').classList.toggle('paused', paused);
  };
  function setRecordingUI(on) {
    const canPause = on && recorder && typeof recorder.pause === 'function';
    $('#btnPause').hidden = !canPause;
    $('#btnPause').classList.remove('paused'); $('#recTime').classList.remove('paused');
    if (!on) recPausedAt = 0;
    $('#modeRow').style.visibility = on ? 'hidden' : '';
    $('#btnSwitch').style.visibility = on ? 'hidden' : '';
    $('#btnGallery').style.visibility = on ? 'hidden' : '';
    $$('#lensRow button').forEach((b) => { if (b.dataset.key !== 'z2') b.disabled = on; });
  }

  // ================= 保存・ギャラリー =================
  const pad = (n, l = 2) => String(n).padStart(l, '0');
  function fileName(prefix, d, ext) {
    return `${prefix}_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}_${pad(d.getMilliseconds(), 3)}.${ext}`;
  }
  async function storeItem(type, shot) {
    const id = Date.now() * 100 + (idSeq++ % 100);
    const meta = {
      id, type, created: shot.date.getTime(), mime: shot.mime, saved: false,
      name: fileName(type === 'video' ? 'VID' : 'IMG', shot.date, shot.ext),
      thumb: shot.thumb, size: shot.blob.size, w: shot.w, h: shot.h,
    };
    await DB.add(meta, shot.blob);
    items.unshift(meta);
    updateGalleryButton();
    return meta;
  }
  function thumbUrl(it) {
    if (!thumbUrls.has(it.id)) thumbUrls.set(it.id, URL.createObjectURL(it.thumb));
    return thumbUrls.get(it.id);
  }
  function updateGalleryButton() {
    const img = $('#lastThumb');
    if (items[0]) img.src = thumbUrl(items[0]); else img.removeAttribute('src');
    const unsaved = items.filter((i) => !i.saved).length;
    const c = $('#galleryCount'); c.hidden = !unsaved; c.textContent = unsaved;
  }

  const IS_ANDROID = /Android/i.test(navigator.userAgent);
  const canShareFiles = () => {
    try { return !!(navigator.canShare && navigator.canShare({ files: [new File([''], 'a.jpg', { type: 'image/jpeg' })] })); } catch { return false; }
  };
  // Android の Chrome：選んだフォルダ（DCIM/Camera など）に直接書き込む → ギャラリーにそのまま出る
  const CAN_PICK_DIR = IS_ANDROID && typeof window.showDirectoryPicker === 'function';
  let saveDir = null; // FileSystemDirectoryHandle
  // 保存方法：auto は iPhone=共有シート、Android=選んだフォルダ（未設定ならダウンロード）、PC=ダウンロード
  function saveVia() {
    const t = S.saveTarget || 'auto';
    if (t === 'share' && canShareFiles()) return 'share';
    if (t === 'download') return 'download';
    if (IS_ANDROID) return saveDir ? 'folder' : 'download';
    return canShareFiles() ? 'share' : 'download';
  }
  function updateSaveLabels() {
    const v = saveVia();
    const label = v === 'share' ? '写真に保存' : v === 'folder' ? 'ギャラリーに保存' : '端末に保存';
    $('#toastSave').textContent = label; $('#vSave').dataset.label = label; $('#vSave').textContent = label;
    $('#gSave').dataset.label = label;
    $('#saveDirRow').hidden = !CAN_PICK_DIR;
    $('#saveDirHint').hidden = !CAN_PICK_DIR;
    $('#saveDirName').textContent = saveDir ? saveDir.name : '未設定（Downloadに保存）';
    $('#saveDirClear').hidden = !saveDir;
  }
  async function loadSaveDir() {
    if (!CAN_PICK_DIR) return;
    try { saveDir = (await DB.kvGet('saveDir')) || null; } catch { saveDir = null; }
    updateSaveLabels();
  }
  async function pickSaveDir() {
    try {
      const d = await window.showDirectoryPicker({ id: 'silentcam-save', mode: 'readwrite', startIn: 'pictures' });
      saveDir = d; await DB.kvSet('saveDir', d);
      updateSaveLabels();
      showToast(null, `保存先：${d.name}`);
    } catch (e) { if (e && e.name !== 'AbortError') { console.error(e); showToast(null, `フォルダを選べませんでした（${e.name}: ${e.message}）`); } }
  }
  // 書き込みの許可を確かめる（requestPermission はボタンを押した直後にだけ出せる）
  async function ensureDirPermission(d) {
    const o = { mode: 'readwrite' };
    if ((await d.queryPermission(o)) === 'granted') return true;
    try { return (await d.requestPermission(o)) === 'granted'; } catch { return false; }
  }
  async function writeToDir(d, files) {
    for (const f of files) {
      const fh = await d.getFileHandle(f.name, { create: true });
      const w = await fh.createWritable();
      try { await w.write(f); await w.close(); } catch (e) { try { await w.abort(); } catch {} throw e; }
    }
  }

  // 保存中にもう一度押されても、同じ保存を重ねない（動画の書き込みは数秒かかる）
  let savingNow = false;
  async function shareItems(list) {
    if (savingNow) { showToast(null, '保存中…'); const e = new Error('saving'); e.name = 'AbortError'; throw e; }
    savingNow = true;
    try { return await shareItemsInner(list); } finally { savingNow = false; }
  }
  async function shareItemsInner(list) {
    let via = saveVia();
    // フォルダ保存：許可の確認は、ボタンを押した直後（ファイルを読む前）に行う
    let dirNote = '';
    if (via === 'folder') {
      let ok = false;
      try { ok = await ensureDirPermission(saveDir); } catch (e) { dirNote = `（${e.name}: ${e.message}）`; }
      if (!ok) { via = 'download'; dirNote = `保存フォルダへの書き込みが許可されなかったため、「Download」に保存しました。保存ボタンをもう一度押して「許可」を選ぶか、設定で保存フォルダを選び直してください。${dirNote}`; }
    }
    const files = [];
    for (const it of list) {
      const b = await DB.blob(it.id);
      if (b) files.push(new File([b], it.name, { type: it.mime, lastModified: it.created }));
    }
    if (!files.length) return false;
    if (via === 'share') {
      await navigator.share({ files });
    } else if (via === 'folder' && await (async () => {
      showToast(null, '保存中…');
      try { await writeToDir(saveDir, files); return true; }
      catch (e) { console.error(e); dirNote = `保存フォルダに書き込めなかったため、「Download」に保存しました。（${e.name}: ${e.message}）`; via = 'download'; return false; }
    })()) {
      if (!S.autoDelete) showToast(null, files.length > 1 ? `${files.length}件をギャラリーに保存しました` : 'ギャラリーに保存しました');
    } else {
      // Android・PC：直接ダウンロード（Androidは「Download」フォルダ → ギャラリー/Googleフォトに表示）
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name;
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        if (i < files.length - 1) await sleep(350); // 連続ダウンロードがブロックされないよう間隔を空ける
      }
      showToast(null, dirNote || (files.length > 1 ? `${files.length}件を端末に保存しました` : '端末に保存しました'));
    }
    for (const it of list) { it.saved = true; await DB.put(it); }
    // 3: 共有メニュー・フォルダへの保存が完了したら、アプリ内からは自動で消す（設定でオフ可）
    if (S.autoDelete && (via === 'share' || via === 'folder')) {
      await deleteItems(list);
      showToast(null, list.length > 1 ? `${list.length}件を保存し、アプリ内から削除しました` : '保存し、アプリ内から削除しました');
    }
    updateGalleryButton(); if (!$('#gallery').hidden) renderGallery();
    return true;
  }

  // 撮影直後の保存：まず共有シートを自動で開き、ブラウザに拒否されたらボタンを出す
  async function offerSave(list, tryAuto) {
    if (tryAuto) {
      try { await shareItems(list); if (saveVia() === 'share') hideToast(); return; } catch (e) { if (e && e.name === 'AbortError') { hideToast(); return; } }
      // フォルダ保存で許可が切れていた等 → 下の「保存」ボタンから（ボタンを押せば許可を出せる）
    }
    showToast(list, list.length > 1 ? `${list.length}件 撮影しました` : list[0].type === 'video' ? '録画しました' : '撮影しました');
  }

  let toastList = null, toastTimer = null;
  function showToast(list, text) {
    toastList = list;
    $('#toastText').textContent = text;
    $('#toastSave').hidden = !list;
    const t = $('#toastThumb');
    if (list && list[0]) { t.src = thumbUrl(list[0]); t.hidden = false; } else t.hidden = true;
    $('#toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, list ? 10000 : 3500);
  }
  function hideToast() { $('#toast').hidden = true; toastList = null; }
  $('#toastSave').onclick = async () => {
    const l = toastList; if (!l) return;
    try { await shareItems(l); if (saveVia() === 'share') hideToast(); } catch (e) { if (e.name !== 'AbortError') showError(e); }
  };
  $('#toastClose').onclick = hideToast;

  function showError(e) {
    console.error(e);
    let msg = (e && e.message) || String(e);
    if (e && e.name === 'NotAllowedError') msg = 'カメラ（またはマイク）へのアクセスが許可されていません。設定 > Safari > カメラ を確認してください。';
    if (e && e.name === 'NotReadableError') msg = 'カメラを起動できませんでした。他のアプリがカメラを使っていないか確認してください。';
    showToast(null, msg);
  }

  // ---- ギャラリー画面 ----
  const selected = new Set(); let selecting = false;
  function renderGallery() {
    const g = $('#gGrid'); g.innerHTML = ''; g.classList.toggle('selecting', selecting);
    if (!items.length) { g.innerHTML = '<div class="empty">まだ撮影していません</div>'; }
    for (const it of items) {
      const c = document.createElement('div'); c.className = 'cell' + (selected.has(it.id) ? ' sel' : '');
      c.innerHTML = `<img src="${thumbUrl(it)}" alt=""><span class="chk"></span>${it.type === 'video' ? '<span class="tag">▶︎ ビデオ</span>' : ''}${it.saved ? '<span class="ok">✓</span>' : ''}`;
      c.onclick = () => {
        if (selecting) { selected.has(it.id) ? selected.delete(it.id) : selected.add(it.id); renderGallery(); }
        else openViewer(it);
      };
      g.appendChild(c);
    }
    $('#gSelect').textContent = selecting ? 'キャンセル' : '選択';
    $('#gAll').hidden = !selecting; $('#gSave').hidden = !selecting; $('#gDelete').hidden = !selecting;
    $('#gDeleteSaved').hidden = selecting || !items.some((i) => i.saved);
    $('#gSave').disabled = $('#gDelete').disabled = !selected.size;
    const gl = $('#gSave').dataset.label || '写真に保存';
    $('#gSave').textContent = selected.size ? `${gl} (${selected.size})` : gl;
  }
  $('#gSelect').onclick = () => { selecting = !selecting; selected.clear(); renderGallery(); };
  $('#gAll').onclick = () => { if (selected.size === items.length) selected.clear(); else items.forEach((i) => selected.add(i.id)); renderGallery(); };
  $('#gSave').onclick = async () => {
    const l = items.filter((i) => selected.has(i.id));
    try { await shareItems(l); selected.clear(); selecting = false; renderGallery(); } catch (e) { if (e.name !== 'AbortError') showError(e); }
  };
  $('#gDelete').onclick = async () => {
    const l = items.filter((i) => selected.has(i.id));
    const unsaved = l.filter((i) => !i.saved).length;
    if (!confirm(`${l.length}件を削除します。${unsaved ? `\n※ うち${unsaved}件はまだ写真アプリに保存していません。` : ''}\nこの操作は取り消せません。`)) return;
    await deleteItems(l); selected.clear(); selecting = false; renderGallery();
  };
  $('#gDeleteSaved').onclick = async () => {
    const l = items.filter((i) => i.saved);
    if (!confirm(`写真アプリに保存済みの${l.length}件をこのアプリから削除します（写真アプリ側は残ります）。`)) return;
    await deleteItems(l); renderGallery();
  };
  async function deleteItems(l) {
    for (const it of l) {
      await DB.del(it.id);
      if (thumbUrls.has(it.id)) { URL.revokeObjectURL(thumbUrls.get(it.id)); thumbUrls.delete(it.id); }
    }
    const ids = new Set(l.map((i) => i.id));
    items = items.filter((i) => !ids.has(i.id));
    updateGalleryButton();
  }

  // ---- ビューア ----
  // 左右スワイプで前後の写真へ切り替え（ギャラリーの並び順＝新しい順）
  let viewerItem = null, viewerUrl = null, viewerSeq = 0;
  async function openViewer(it, dir = 0) {
    const seq = ++viewerSeq;
    viewerItem = it;
    const b = await DB.blob(it.id);
    if (seq !== viewerSeq) return; // 素早く連続スワイプしたときは最後の1枚だけ表示
    const url = URL.createObjectURL(b);
    const body = $('#vBody');
    const el = document.createElement(it.type === 'video' ? 'video' : 'img');
    el.src = url;
    if (it.type === 'video') { el.controls = true; el.playsInline = true; }
    body.innerHTML = ''; body.appendChild(el);
    if (viewerUrl) URL.revokeObjectURL(viewerUrl);
    viewerUrl = url;
    if (dir) { // 横から滑り込むアニメーション
      el.style.transform = `translateX(${dir * 40}%)`; el.style.opacity = '0';
      requestAnimationFrame(() => requestAnimationFrame(() => { el.style.transition = 'transform .2s ease-out, opacity .2s'; el.style.transform = ''; el.style.opacity = ''; }));
    }
    const d = new Date(it.created);
    const idx = items.findIndex((x) => x.id === it.id);
    $('#vPos').textContent = items.length > 1 ? `${idx + 1} / ${items.length}` : '';
    $('#vTitle').textContent = `${d.toLocaleString('ja-JP')}　${it.w}×${it.h}　${(it.size / 1048576).toFixed(1)}MB${it.saved ? '　✓保存済み' : ''}`;
    updateViewerBar();
    $('#viewer').hidden = false;
  }
  function stepViewer(delta) {
    const idx = items.findIndex((x) => x.id === (viewerItem && viewerItem.id));
    const next = items[idx + delta];
    if (idx < 0 || !next) { bounceViewer(delta); return false; }
    openViewer(next, delta);
    return true;
  }
  function bounceViewer(delta) { // 端に来たら少し揺らして知らせる
    const el = $('#vBody').firstElementChild; if (!el) return;
    el.style.transition = 'transform .12s'; el.style.transform = `translateX(${-delta * 24}px)`;
    setTimeout(() => { el.style.transform = ''; }, 120);
  }
  function closeViewer() {
    viewerSeq++;
    if (selected.size) { selecting = true; renderGallery(); }
    $('#viewer').hidden = true; $('#vBody').innerHTML = '';
    if (viewerUrl) { URL.revokeObjectURL(viewerUrl); viewerUrl = null; }
  }
  // スワイプ操作：指に合わせて画像を動かし、一定以上動かしたら切り替え
  (() => {
    const body = $('#vBody'); let sx = 0, sy = 0, dx = 0, mode = null;
    body.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) { mode = 'off'; return; }
      sx = e.touches[0].clientX; sy = e.touches[0].clientY; dx = 0; mode = null;
    }, { passive: true });
    body.addEventListener('touchmove', (e) => {
      if (mode === 'off' || e.touches.length !== 1) return;
      const x = e.touches[0].clientX - sx, y = e.touches[0].clientY - sy;
      if (!mode && Math.hypot(x, y) > 10) mode = Math.abs(x) > Math.abs(y) ? 'h' : 'v';
      if (mode !== 'h') return;
      e.preventDefault(); dx = x;
      const el = body.firstElementChild; if (el) { el.style.transition = 'none'; el.style.transform = `translateX(${dx}px)`; }
    }, { passive: false });
    body.addEventListener('touchend', () => {
      if (mode === 'h') {
        const el = body.firstElementChild;
        const ok = Math.abs(dx) > Math.min(80, body.clientWidth * 0.18) && stepViewer(dx < 0 ? 1 : -1);
        if (!ok && el) { el.style.transition = 'transform .18s'; el.style.transform = ''; }
      }
      mode = null; dx = 0;
    });
    addEventListener('keydown', (e) => {
      if ($('#viewer').hidden) return;
      if (e.key === 'ArrowRight') stepViewer(1); else if (e.key === 'ArrowLeft') stepViewer(-1); else if (e.key === 'Escape') closeViewer();
    });
  })();
  // 選択中の写真があればそれをまとめて、なければ表示中の1枚を対象にする
  const viewerTargets = () => (selected.size ? items.filter((i) => selected.has(i.id)) : viewerItem ? [viewerItem] : []);
  function updateViewerBar() {
    const n = selected.size, on = !!viewerItem && selected.has(viewerItem.id);
    $('#vPick').classList.toggle('on', on);
    $('#vPick').setAttribute('aria-pressed', String(on));
    $('#vPickLabel').textContent = n ? `${n}枚選択` : '選択';
    const label = $('#vSave').dataset.label || '写真に保存';
    $('#vSave').textContent = n ? `${n}枚を保存` : label;
    $('#vDelete').textContent = n ? `${n}枚削除` : '削除';
  }
  $('#vPick').onclick = () => {
    if (!viewerItem) return;
    if (selected.has(viewerItem.id)) selected.delete(viewerItem.id); else selected.add(viewerItem.id);
    updateViewerBar();
  };
  // 削除・保存で消える写真の次に表示する写真を求める
  function nextAfter(gone) {
    const idx = items.findIndex((x) => x.id === viewerItem.id);
    for (let i = idx; i < items.length; i++) if (!gone.has(items[i].id)) return items[i];
    for (let i = idx - 1; i >= 0; i--) if (!gone.has(items[i].id)) return items[i];
    return null;
  }
  $('#vSave').onclick = async () => {
    const l = viewerTargets(); if (!l.length) return;
    const next = nextAfter(new Set(l.map((i) => i.id)));
    try {
      await shareItems(l);
      selected.clear(); selecting = false; renderGallery();
      if (items.some((x) => x.id === viewerItem.id)) openViewer(viewerItem);
      else if (next && items.some((x) => x.id === next.id)) openViewer(next, 1);
      else closeViewer();
    } catch (e) { if (e.name !== 'AbortError') showError(e); }
  };
  $('#vDelete').onclick = async () => {
    const l = viewerTargets(); if (!l.length) return;
    const unsaved = l.filter((i) => !i.saved).length;
    const msg = l.length > 1
      ? `${l.length}枚を削除します。${unsaved ? `\n※ うち${unsaved}枚はまだ写真アプリに保存していません。` : ''}\nこの操作は取り消せません。`
      : `削除します。${unsaved ? '\n※ まだ写真アプリに保存していません。' : ''}\nこの操作は取り消せません。`;
    if (!confirm(msg)) return;
    // 削除後は、今の位置に近い残りの写真を表示して選別を続けられるようにする
    const idx = items.findIndex((x) => x.id === viewerItem.id);
    const gone = new Set(l.map((i) => i.id));
    const rest = items.filter((x) => !gone.has(x.id));
    let next = null;
    for (let i = idx; i < items.length && !next; i++) if (!gone.has(items[i].id)) next = items[i];
    for (let i = idx - 1; i >= 0 && !next; i--) if (!gone.has(items[i].id)) next = items[i];
    await deleteItems(l); selected.clear(); selecting = false; renderGallery();
    if (next && rest.length) openViewer(next, 1); else closeViewer();
  };

  // ================= 設定画面 =================
  function bindSettings() {
    const sel = { setSaveMode: 'saveMode', setSaveTarget: 'saveTarget', setQuality: 'quality', setVideoRes: 'videoRes', setVideoFps: 'videoFps' };
    for (const [id, key] of Object.entries(sel)) {
      const el = $('#' + id); el.value = S[key];
      el.onchange = () => { S[key] = el.value; saveSettings(); if (key === 'saveTarget') updateSaveLabels(); if ((key === 'videoRes' || key === 'videoFps') && S.mode === 'video') restartSoon(); };
    }
    $('#saveDirPick').onclick = pickSaveDir;
    $('#saveDirClear').onclick = async () => { saveDir = null; try { await DB.kvSet('saveDir', undefined); } catch {} updateSaveLabels(); };
    const chk = { setAutoDelete: 'autoDelete', setLocation: 'location', setGrid: 'grid', setLevel: 'level', setMirror: 'mirror', setAudio: 'audio' };
    for (const [id, key] of Object.entries(chk)) {
      const el = $('#' + id); el.checked = !!S[key];
      el.onchange = () => {
        S[key] = el.checked; saveSettings();
        if (key === 'location') { if (S.location) startGeo(); else { stopGeo(); lastGeo = null; } }
        if (key === 'grid') updateTopbar();
        if (key === 'level') { if (S.level) enableLevel(); else disableLevel(); }
      };
    }
  }
  function updateInfo() {
    const s = track ? track.getSettings() : {};
    const lines = [
      `アプリ版: v${APP_VERSION}`,
      `カメラ: ${track ? track.label || '-' : '-'}`,
      `映像解像度: ${video.videoWidth}×${video.videoHeight}${s.frameRate ? ` / ${Math.round(s.frameRate)}fps` : ''}`,
      `ズーム: ${hwZoom ? `光学/デジタル（${caps.zoom.min}〜${caps.zoom.max}×）` : 'デジタル（切り抜き）'}`,
      `ピント: ${hwFocus() ? 'タップで合わせる' : '自動のみ（このブラウザは指定不可）'}`,
      `明るさ: ${hwEV() ? 'カメラで調整' : '画像補正（写真のみ）'}`,
      `データ保護: ${persistState}`,
      `ライト: ${caps.torch ? '対応' : isFront() ? '画面フラッシュ' : '非対応'}${torchErr ? `（${torchErr}）` : ''}`,
      `カメラ一覧: ${devices.map((d) => `${d.label || '?'}[${d.kind || '-'}]`).join(' / ') || '-'}`,
      `色空間: ${P3 ? 'Display P3' : canvas ? 'sRGB' : '撮影時に判定'}`,
      `フィルタ処理: ${CTX_FILTER ? 'GPU' : 'ソフトウェア'}`,
      `録画形式: ${codecLabel(pickMime())}`,
      `音声セッション: ${navigator.audioSession ? `${navigator.audioSession.type} / ${navigator.audioSession.state || '-'}` : '非対応'}`,
    ];
    $('#infoText').innerHTML = lines.map((l) => l.replace(/&/g, '&amp;').replace(/</g, '&lt;')).join('<br>');
  }

  // ================= イベント =================
  let flashBusy = false;
  $('#btnFlash').onclick = async () => {
    if (flashBusy) return;
    S.flash = !S.flash; saveSettings(); updateTopbar();
    if (isFront()) return;
    if (!S.flash) { if (S.mode === 'video') setTorch(false); return; }
    flashBusy = true;
    try {
      const ok = await ensureTorch();
      if (S.mode !== 'video') await setTorch(false); // 写真は撮影時だけ点灯
      if (!ok) {
        // 「非対応」と確定した端末では、次回からボタンを隠す
        if (/Overconstrained|NotSupported/.test(torchErr)) S.noTorch = true;
        S.flash = false; saveSettings(); updateTopbar(); torchNotice();
      }
    } finally { flashBusy = false; updateInfo(); }
  };
  function torchNotice() { showToast(null, `この端末のブラウザではライトを操作できないため、フラッシュボタンを非表示にします（${torchErr || 'torch非対応'}）`); }
  $('#btnTimer').onclick = () => { S.timer = S.timer === 0 ? 3 : S.timer === 3 ? 10 : 0; saveSettings(); updateTopbar(); };
  $('#btnAspect').onclick = () => {
    const order = ['4:3', '16:9', '1:1'];
    S.aspect = order[(order.indexOf(S.aspect) + 1) % order.length]; saveSettings(); updateTopbar(); fitFinder();
  };
  $('#btnFilter').onclick = () => { const st = $('#filterStrip'); st.hidden = !st.hidden; if (!st.hidden) buildFilterStrip(); };
  $('#btnSettings').onclick = () => { updateInfo(); $('#settings').hidden = false; };
  let peekTimer = 0, peeked = false, peekUrl = null, pressing = false;
  $('#btnGallery').onclick = () => {
    if (peeked) { peeked = false; return; } // 長押しプレビュー後の指離しではギャラリーを開かない
    selecting = false; selected.clear(); renderGallery(); $('#gallery').hidden = false;
  };
  async function showPeek() {
    const it = items[0]; if (!it) return;
    peeked = true;
    const b = await DB.blob(it.id); if (!b || !pressing) return; // 読み込み中に指を離したら表示しない
    if (peekUrl) URL.revokeObjectURL(peekUrl);
    peekUrl = URL.createObjectURL(b);
    const el = document.createElement(it.type === 'video' ? 'video' : 'img');
    el.src = peekUrl; if (it.type === 'video') { el.muted = true; el.autoplay = true; el.loop = true; el.playsInline = true; }
    $('#peekBody').innerHTML = ''; $('#peekBody').appendChild(el);
    $('#peek').hidden = false;
  }
  function hidePeek() {
    clearTimeout(peekTimer);
    if ($('#peek').hidden) return;
    $('#peek').hidden = true; $('#peekBody').innerHTML = '';
    if (peekUrl) { URL.revokeObjectURL(peekUrl); peekUrl = null; }
  }
  $('#btnGallery').addEventListener('pointerdown', () => { pressing = true; peeked = false; clearTimeout(peekTimer); peekTimer = setTimeout(showPeek, 350); });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) $('#btnGallery').addEventListener(type, () => { pressing = false; clearTimeout(peekTimer); hidePeek(); });
  $('#btnGallery').addEventListener('contextmenu', (e) => e.preventDefault());
  $$('[data-close]').forEach((b) => { b.onclick = () => { const id = b.dataset.close; if (id === 'viewer') closeViewer(); else $('#' + id).hidden = true; }; });
  $('#btnSwitch').onclick = () => {
    if (recorder || busy) return;
    S.facing = S.facing === 'front' ? 'back' : 'front'; saveSettings();
    startCamera().catch(showError);
  };
  $$('#modeRow button').forEach((b) => {
    b.onclick = () => {
      if (recorder || busy || S.mode === b.dataset.mode) return;
      S.mode = b.dataset.mode; saveSettings(); updateTopbar();
      startCamera().catch(showError);
    };
  });

  // ピンチズーム
  let pinch = null;
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  finder.addEventListener('touchstart', (e) => { if (e.touches.length === 2) pinch = { d: dist(e.touches), z: zoom }; }, { passive: true });
  finder.addEventListener('touchmove', (e) => { if (pinch && e.touches.length === 2) { e.preventDefault(); setZoom(pinch.z * dist(e.touches) / pinch.d); } }, { passive: false });
  finder.addEventListener('touchend', (e) => { if (e.touches.length < 2) pinch = null; });
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('dblclick', (e) => e.preventDefault());

  addEventListener('resize', () => { updateRotation(); setTimeout(updateRotation, 150); });
  if (screen.orientation) screen.orientation.addEventListener('change', () => setTimeout(updateRotation, 50));
  video.addEventListener('resize', () => { fitFinder(); applyPreview(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (recorder) recorder.stop();
      stopGeo();
    } else if ($('#startScreen').hidden) {
      startGeo();
      if (!track || track.readyState === 'ended' || track.muted) restartSoon();
    }
  });

  // ================= 1: 写真データの保護 =================
  // ブラウザに「容量が足りなくても消さないで」と申請（ホーム画面のアプリは通りやすい）
  let persistState = '未確認';
  async function requestPersist() {
    try {
      if (!navigator.storage || !navigator.storage.persist) { persistState = '非対応'; return; }
      let ok = await navigator.storage.persisted();
      if (!ok) ok = await navigator.storage.persist();
      persistState = ok ? '有効（自動削除されません）' : '未許可（ホーム画面に追加すると有効になりやすい）';
      if (navigator.storage.estimate) {
        const e = await navigator.storage.estimate();
        if (e && e.usage != null) persistState += ` / 使用 ${(e.usage / 1048576).toFixed(0)}MB`;
      }
    } catch { persistState = '確認できませんでした'; }
    updateInfo();
  }

  // ================= 起動 =================
  async function boot(auto = false) {
    try {
      $('#btnStart').disabled = true;
      await startCamera();
      $('#startScreen').hidden = true;
      requestPersist();
      startGeo();
      if (S.level) {
        // iOSはモーション許可にタップ操作が必要なので、自動起動時は最初のタップで有効化
        if (auto && typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
          document.addEventListener('click', () => enableLevel(), { once: true });
        } else enableLevel();
      }
    } catch (e) {
      console.error(e);
      $('#startMsg').textContent = cameraErrorText(e);
    } finally { $('#btnStart').disabled = false; }
  }
  $("#btnStart").onclick = () => boot(false);

  // ---- 端末・ブラウザ判定とエラー案内 ----
  const UA = navigator.userAgent;
  const IS_IOS = /iPhone|iPad|iPod/i.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const IN_APP = / Line\/|FBAN|FBAV|Instagram|Twitter|MicroMessenger|KAKAOTALK|; wv\)/i.test(UA);
  function cameraErrorText(e) {
    const name = (e && e.name) || '';
    if (IN_APP) return 'アプリ内ブラウザ（LINEなど）ではカメラを使えないことがあります。右上のメニューから「ブラウザで開く」を選び、' + (IS_ANDROID ? 'Chrome' : 'Safari') + 'で開いてください。';
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      if (IS_ANDROID) return 'カメラが許可されていません。\n① アドレスバー左の鍵（または設定）アイコン →「権限」→「カメラ」を許可\n② それでもだめなら、Androidの「設定 > アプリ > Chrome > 権限 > カメラ」を許可\n③ クイック設定の「カメラへのアクセス」がオフならオンに\nその後、ページを再読み込みしてください。';
      if (IS_IOS) return 'カメラへのアクセスが許可されていません。iPhoneの「設定 > アプリ > Safari > カメラ」で「確認」または「許可」にしてから、もう一度お試しください。';
      return 'カメラへのアクセスが許可されていません。ブラウザのサイト設定でカメラを許可してから、ページを再読み込みしてください。';
    }
    if (name === 'NotReadableError' || name === 'AbortError') return 'カメラを開けませんでした。ほかのアプリ（カメラ・ビデオ通話など）がカメラを使っていないか確認し、閉じてから再度お試しください。';
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return '使えるカメラが見つかりませんでした。';
    return `カメラを起動できませんでした：${name ? name + ' / ' : ''}${(e && e.message) || e}`;
  }
  // LINEのアプリ内ブラウザは openExternalBrowser=1 で既定ブラウザに切り替えられる
  if (/ Line\//i.test(UA) && !/[?&]openExternalBrowser=1/.test(location.search)) {
    const u = new URL(location.href); u.searchParams.set('openExternalBrowser', '1'); location.replace(u.toString());
  }

  (async () => {
    bindSettings(); updateTopbar(); updateSaveLabels(); loadSaveDir(); updateRotation();
    if (IN_APP) $('#startMsg').textContent = cameraErrorText(null);
    try { items = (await DB.all()).sort((a, b) => b.id - a.id); updateGalleryButton(); } catch (e) { console.warn(e); }
    try {
      const p = navigator.permissions && await navigator.permissions.query({ name: 'camera' });
      if (p && p.state === "granted") boot(true);
      else if (p && p.state === "denied") $('#startMsg').textContent = cameraErrorText({ name: 'NotAllowedError' });
    } catch {}
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  })();
})();
