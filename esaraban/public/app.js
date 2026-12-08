// Vanilla JS only — no framework/bundler available in this environment.
(function () {
  const root = document.documentElement;

  // ---------- theme ----------
  const THEME_KEY = 'esaraban_theme';
  function applyTheme(t) {
    if (t === 'light' || t === 'dark') root.setAttribute('data-theme', t);
    else root.removeAttribute('data-theme');
  }
  applyTheme(localStorage.getItem(THEME_KEY));
  window.toggleTheme = function () {
    const current = root.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const next = current === 'dark' ? 'light' : 'dark';
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
  };

  // ---------- toast notifications (replaces jarring alert() popups) ----------
  window.toast = function (message, type) {
    type = type || 'info'; // 'success' | 'danger' | 'warning' | 'info'
    let container = document.getElementById('toastContainer');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toastContainer';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }
    const el = document.createElement('div');
    el.className = 'toast toast-' + type;
    el.setAttribute('role', type === 'danger' ? 'alert' : 'status');
    el.textContent = message;
    container.appendChild(el);
    requestAnimationFrame(function () { el.classList.add('show'); });
    const life = type === 'danger' ? 5000 : 3000;
    setTimeout(function () {
      el.classList.remove('show');
      setTimeout(function () { el.remove(); }, 250);
    }, life);
  };

  // ---------- mobile sidebar ----------
  window.toggleSidebar = function (show) {
    const sb = document.getElementById('sidebar');
    const bd = document.getElementById('sidebarBackdrop');
    if (!sb) return;
    sb.classList.toggle('open', show);
    if (bd) bd.classList.toggle('show', show);
  };

  // ---------- generic confirm-submit ----------
  document.addEventListener('submit', function (e) {
    const form = e.target;
    if (form.dataset.confirm && !confirm(form.dataset.confirm)) {
      e.preventDefault();
    }
  });

  // ---------- file -> base64 for upload (no multipart parser server-side) ----------
  window.attachFilePreview = function (input, previewId) {
    const preview = document.getElementById(previewId);
    if (preview) preview.textContent = input.files[0] ? input.files[0].name + ' (' + Math.round(input.files[0].size / 1024) + ' KB)' : '';
  };

  window.MAX_ATTACH_FILES = 8;
  const MAX_ATTACH_BYTES = 10 * 1024 * 1024;

  function fileSizeText(bytes) {
    return bytes >= 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + ' MB' : Math.round(bytes / 1024) + ' KB';
  }

  /**
   * ช่องแนบไฟล์แบบเลือกได้หลายไฟล์พร้อมกัน (สูงสุด window.MAX_ATTACH_FILES ไฟล์)
   *
   * ทำไมต้องมีรายการให้เห็น ไม่ใช่แค่ใส่ multiple ไว้เฉยๆ: ช่อง input แบบ multiple ของเบราว์เซอร์
   * แสดงแค่ "เลือกไฟล์ 6 ไฟล์" ลอยๆ ผู้ใช้จึงไม่มีทางรู้ว่าเลือกไฟล์ไหนไปบ้าง เลือกซ้ำหรือเปล่า
   * และเอาไฟล์ที่หยิบผิดออกทีละไฟล์ไม่ได้เลย (ต้องเลือกใหม่ทั้งชุด) ซึ่งเจ็บมากตอนหนังสือมีสิ่งที่
   * ส่งมาด้วยหลายฉบับและต้องไล่หาในโฟลเดอร์สแกนทีละไฟล์
   *
   * และทำไมต้องเลื่อนลำดับได้: ไฟล์แรกคือ "ไฟล์หลัก" ซึ่งเป็นไฟล์ที่ตราประทับรับและความเห็น ผอ. จะ
   * ไปลงจริง (ดู applyStampToFirstAttachment ใน routes/documents.js) ถ้าเลือกไฟล์มาแล้วเรียงผิด
   * ตราจะไปลงบนใบแนบแทนที่จะเป็นตัวหนังสือ โดยไม่มีอะไรเตือน — เบราว์เซอร์เรียงไฟล์ตามที่ระบบไฟล์
   * ส่งมา ไม่ใช่ตามที่ผู้ใช้กดเลือก จึงต้องให้ย้ายได้เอง
   *
   * เก็บผลไว้ใน input.files ตามเดิม (เขียนกลับผ่าน DataTransfer) เพื่อให้โค้ดที่อ่าน input.files
   * อยู่แล้วใช้ต่อได้โดยไม่ต้องรู้ว่ามีตัวช่วยนี้อยู่
   */
  window.attachMultiPreview = function (input, previewId, opts) {
    opts = opts || {};
    const max = opts.max || window.MAX_ATTACH_FILES;
    const preview = document.getElementById(previewId);
    if (!preview) return;

    // kept ต้องถูกอัปเดตที่นี่ที่เดียวเสมอ — ตอน change เบราว์เซอร์เขียนทับ input.files ไปแล้ว จึงอ่าน
    // "ของเดิม" จาก input.files ไม่ได้ ต้องจำไว้เอง และถ้าปุ่ม ✕/▲ ไปแก้ input.files โดยไม่แตะ kept
    // ไฟล์ที่เพิ่งกดเอาออกจะกลับมาเองตอนเลือกไฟล์รอบถัดไป
    let kept = [];
    function setFiles(list) {
      kept = list.slice();
      const dt = new DataTransfer();
      kept.forEach((f) => dt.items.add(f));
      input.files = dt.files;
      render();
    }

    function render() {
      const files = Array.prototype.slice.call(input.files);
      preview.innerHTML = '';
      if (!files.length) return;

      const ol = document.createElement('ol');
      ol.className = 'file-pick-list';
      files.forEach(function (f, i) {
        const li = document.createElement('li');

        const name = document.createElement('span');
        name.className = 'file-pick-name';
        name.textContent = f.name + ' (' + fileSizeText(f.size) + ')';
        li.appendChild(name);

        if (i === 0 && opts.mainBadge !== false) {
          const badge = document.createElement('span');
          badge.className = 'badge badge-info';
          badge.textContent = 'ไฟล์หลัก';
          badge.title = 'ตราประทับรับและความเห็นของผู้อำนวยการจะไปลงบนไฟล์นี้';
          li.appendChild(badge);
        }

        if (i > 0) {
          const up = document.createElement('button');
          up.type = 'button';
          up.className = 'btn btn-outline btn-sm';
          up.textContent = '▲';
          up.title = 'เลื่อนขึ้น' + (i === 1 && opts.mainBadge !== false ? ' (ทำให้เป็นไฟล์หลัก)' : '');
          up.setAttribute('aria-label', 'เลื่อนไฟล์ ' + f.name + ' ขึ้นหนึ่งลำดับ');
          up.onclick = function () {
            const next = files.slice();
            next[i - 1] = files[i];
            next[i] = files[i - 1];
            setFiles(next);
          };
          li.appendChild(up);
        }

        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'btn btn-outline btn-sm';
        rm.textContent = '✕';
        rm.title = 'เอาไฟล์นี้ออก';
        rm.setAttribute('aria-label', 'เอาไฟล์ ' + f.name + ' ออกจากรายการ');
        rm.onclick = function () { setFiles(files.filter((_, j) => j !== i)); };
        li.appendChild(rm);

        ol.appendChild(li);
      });
      preview.appendChild(ol);

      const note = document.createElement('div');
      note.className = 'help-text';
      note.textContent = 'เลือกไว้ ' + files.length + ' ไฟล์ จากสูงสุด ' + max + ' ไฟล์'
        + (files.length > 1 && opts.mainBadge !== false ? ' · ไฟล์ลำดับที่ 1 คือไฟล์ที่ตราประทับจะไปลง กด ▲ เพื่อเปลี่ยนได้' : '');
      preview.appendChild(note);
    }

    // เลือกรอบใหม่ให้ "เพิ่มเข้าไป" ไม่ใช่แทนที่ของเดิม — ไฟล์สแกนมักกระจายอยู่หลายโฟลเดอร์ ถ้าเลือก
    // รอบที่สองแล้วรอบแรกหายไปเงียบๆ ผู้ใช้จะกดบันทึกโดยเชื่อว่าแนบครบแล้ว (ตัวกันไฟล์ซ้ำอยู่ที่
    // ชื่อ+ขนาด เพราะ File object คนละตัวกันเทียบด้วย === ไม่ได้)
    function absorb(incoming) {
      const merged = kept.slice();
      const rejected = { big: [], dup: [] };
      incoming.forEach(function (f) {
        if (f.size > MAX_ATTACH_BYTES) { rejected.big.push(f.name); return; }
        if (merged.some((k) => k.name === f.name && k.size === f.size)) { rejected.dup.push(f.name); return; }
        merged.push(f);
      });
      const overflow = merged.length > max ? merged.length - max : 0;
      const final = merged.slice(0, max);

      if (rejected.big.length) window.toast('ไฟล์ใหญ่เกิน 10MB จึงไม่ได้แนบ: ' + rejected.big.join(', '), 'warning');
      if (rejected.dup.length) window.toast('ไฟล์นี้เลือกไว้แล้ว: ' + rejected.dup.join(', '), 'info');
      if (overflow) window.toast('แนบได้สูงสุด ' + max + ' ไฟล์ต่อครั้ง — อีก ' + overflow + ' ไฟล์ยังไม่ได้แนบ แนบเพิ่มได้อีกหลังบันทึกเอกสารแล้ว', 'warning');

      setFiles(final);
    }

    input.addEventListener('change', function () { absorb(Array.prototype.slice.call(input.files)); });

    render();
    // add() มีไว้ให้โค้ดที่ได้ไฟล์มาจากทางอื่น (เช่นไฟล์ที่แชร์มาจากแอปไลน์) ใส่เข้ารายการนี้ได้โดย
    // ไม่ต้องไปเขียน input.files เอง ซึ่งจะทำให้ kept ไม่ตรงกับที่แสดงอยู่
    return {
      files: () => Array.prototype.slice.call(input.files),
      add: (list) => absorb(Array.prototype.slice.call(list)),
      clear: () => setFiles([]),
    };
  };

  /**
   * ส่ง JSON ไปที่เซิร์ฟเวอร์ — จัดการกรณี "ต้องถามยืนยันแล้วส่งใหม่" ให้ที่เดียว
   *
   * บางอย่างระบบกันไว้ก่อนเพราะไม่แน่ใจว่าผู้ใช้ตั้งใจหรือกดพลาด (เช่นเพิ่งลงทะเบียนเรื่องชื่อเดียวกัน
   * ไปเมื่อครู่ หรือเพิ่งกดประชาสัมพันธ์ไปแล้ว) เซิร์ฟเวอร์จะตอบ 409 พร้อม confirmRetry มาให้
   * — กันไว้ก่อนแต่ห้ามกันตาย เพราะบางทีก็เป็นคนละเรื่องกันจริงๆ (ดู services/validate.js)
   *
   * คืน null ถ้าผู้ใช้กดยกเลิกตอนถามยืนยัน / โยน Error ถ้าเซิร์ฟเวอร์ปฏิเสธจริง
   */
  window.postJson = async function (endpoint, payload) {
    const send = (body) => fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).then(async (r) => ({ ok: r.ok, data: await r.json().catch(() => ({})) }));

    let { ok, data } = await send(payload);
    if (!ok && data.confirmRetry && data.confirmRetry.field) {
      if (!confirm(data.confirmRetry.message)) {
        // ต้องบอกให้ชัดว่า "ยังไม่ได้บันทึก" — เดิมกดยกเลิกแล้วปุ่มกลับเป็นปกติเฉยๆ ไม่มีข้อความใดๆ
        // ซึ่งหน้าตาเหมือนบันทึกสำเร็จทุกประการ ธุรการจึงปิดหน้าไปโดยเข้าใจว่าลงทะเบียนแล้ว
        // แล้วไปรู้ทีหลังว่าหนังสือไม่อยู่ในทะเบียน (โรงเรียนเจอจริงกับหนังสือรับสองฉบับ)
        if (window.toast) window.toast('ยกเลิกแล้ว — ยังไม่ได้บันทึกอะไรลงระบบ', 'warning');
        return null;
      }
      ({ ok, data } = await send(Object.assign({}, payload, { [data.confirmRetry.field]: true })));
    }
    if (!ok) throw new Error(data.error || 'เกิดข้อผิดพลาด');
    return data;
  };

  window.submitWithFile = async function (formEl, fileInputId, endpoint, opts) {
    opts = opts || {};
    const fileInput = document.getElementById(fileInputId);
    const btn = formEl.querySelector('[type=submit]');
    if (btn) window.setBtnLoading(btn, opts.submitLabel ? 'กำลัง' + opts.submitLabel + '...' : 'กำลังบันทึก...');
    try {
      const formData = new FormData(formEl);
      const payload = {};
      for (const [k, v] of formData.entries()) payload[k] = v;

      if (fileInput && fileInput.files[0]) {
        if (fileInput.files[0].size > 10 * 1024 * 1024) {
          window.toast('ไฟล์ต้องมีขนาดไม่เกิน 10MB', 'warning');
          if (btn) window.restoreBtn(btn);
          return;
        }
        payload.fileName = fileInput.files[0].name;
        payload.fileType = fileInput.files[0].type || 'application/octet-stream';
        payload.fileDataBase64 = await fileToBase64(fileInput.files[0]);
      }

      const data = await window.postJson(endpoint, payload);
      if (data === null) { if (btn) window.restoreBtn(btn); return; } // ผู้ใช้กดยกเลิกตอนถามยืนยัน
      window.location.href = data.redirect || window.location.href;
    } catch (err) {
      window.toast(err.message || 'เกิดข้อผิดพลาด', 'danger');
      if (btn) window.restoreBtn(btn);
    }
  };

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }
  window.fileToBase64 = fileToBase64;

  // keeps the "data:image/png;base64,..." prefix — used where the value is stored/rendered as-is (signature image)
  window.fileToDataUrl = function (file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  };

  /**
   * ย่อรูปเป็นสี่เหลี่ยมจัตุรัสขนาด size x size แล้วคืนเป็น data URL (JPEG)
   *
   * ต้องย่อตั้งแต่ในเบราว์เซอร์ เพราะรูปจากกล้องมือถือใบละ 3-8MB ถ้าส่งขึ้นไปดิบๆ จะถูกปฏิเสธทุกใบ
   * แล้วครูจะสรุปว่า "อัปรูปไม่ได้" โดยไม่รู้ว่าต้องย่อรูปเองก่อน (ซึ่งบนมือถือก็ทำไม่ได้ง่ายๆ อยู่ดี)
   *
   * ตัดจากกึ่งกลางรูป เพราะรูปคนมักอยู่กลางเฟรม และวงกลมอวตารตัดขอบทิ้งอยู่แล้ว
   * ใช้ createImageBitmap ถ้ามี (เร็วกว่าและไม่ต้องรอ onload) ไม่งั้นถอยไปใช้ <img> ธรรมดา
   */
  window.squareThumbnail = async function (file, size) {
    const side = size || 256;
    const bitmap = await loadBitmap(file);
    const src = Math.min(bitmap.width, bitmap.height);
    const sx = (bitmap.width - src) / 2;
    const sy = (bitmap.height - src) / 2;
    const canvas = document.createElement('canvas');
    canvas.width = side;
    canvas.height = side;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, sx, sy, src, src, 0, 0, side, side);
    if (bitmap.close) bitmap.close();
    // JPEG เสมอ ไม่ว่าต้นทางจะเป็นชนิดไหน — PNG ของรูปถ่ายใหญ่กว่า JPEG หลายเท่าโดยไม่ได้คุณภาพกลับมา
    return canvas.toDataURL('image/jpeg', 0.85);
  };

  /**
   * ตัดขอบว่างรอบลายเซ็นออก ให้เหลือเฉพาะส่วนที่มีหมึกจริง
   *
   * ปัญหาที่แก้: canvas.toDataURL() ส่งออก "ทั้งกระดานวาด" เสมอ ถ้าผู้ลงนามเซ็นค่อนไปทางซ้าย
   * รูปที่ได้จะมีพื้นที่ว่างติดมาทางขวาเป็นแถบใหญ่ พอเอาไปแสดงตรงกลางที่ไหนก็ตาม ตัวลายเซ็นจะเบี้ยว
   * ไปอยู่ซ้ายของชื่อ ทั้งในไทม์ไลน์ หน้าพิมพ์ และ "ตราประทับบนไฟล์ PDF ฉบับจริง" ซึ่งเป็นที่ที่
   * สำคัญที่สุด (ผู้อำนวยการแจ้งมาจากหนังสือที่ลงนามเสร็จแล้ว)
   *
   * นับว่าเป็นหมึกเมื่อจุดนั้นทึบพอและไม่ใช่สีขาว — ครอบคลุมทั้งลายเซ็นที่วาดบนพื้นโปร่งใส
   * และรูปถ่าย/สแกนลายเซ็นบนกระดาษขาว ถ้าหาขอบไม่เจอ (รูปว่าง หรือพื้นเข้มทั้งใบ) คืนรูปเดิมไป
   * ตามเดิม ดีกว่าเดาแล้วตัดผิด
   */
  const TRIM_PAD = 6;
  window.trimSignatureMargins = function (source) {
    const w = source.width || source.naturalWidth;
    const h = source.height || source.naturalHeight;
    if (!w || !h) return null;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, w, h);

    let data;
    try {
      data = ctx.getImageData(0, 0, w, h).data;
    } catch (err) {
      return null; // รูปจากคนละต้นทาง (tainted canvas) — ไม่ตัด ดีกว่าพัง
    }
    let top = h; let left = w; let right = -1; let bottom = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const alpha = data[i + 3];
        if (alpha < 24) continue;
        // ขาว (หรือเกือบขาว) บนพื้นทึบ = กระดาษ ไม่ใช่หมึก
        if (data[i] > 244 && data[i + 1] > 244 && data[i + 2] > 244) continue;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
    if (right < 0 || bottom < 0) return null;

    const x0 = Math.max(0, left - TRIM_PAD);
    const y0 = Math.max(0, top - TRIM_PAD);
    const x1 = Math.min(w, right + 1 + TRIM_PAD);
    const y1 = Math.min(h, bottom + 1 + TRIM_PAD);
    if (x1 - x0 >= w && y1 - y0 >= h) return null; // ไม่มีอะไรให้ตัด

    const out = document.createElement('canvas');
    out.width = x1 - x0;
    out.height = y1 - y0;
    out.getContext('2d').drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    // PNG เสมอ เพื่อรักษาพื้นโปร่งใสของลายเซ็นที่วาดเอง (JPEG จะกลายเป็นพื้นดำ)
    return out.toDataURL('image/png');
  };

  /** ตัดขอบว่างของไฟล์ลายเซ็นที่ผู้ใช้เลือกมา — คืน data URL เดิมถ้าตัดไม่ได้ */
  window.trimSignatureFile = async function (file) {
    const original = await window.fileToDataUrl(file);
    try {
      const bitmap = await loadBitmap(file);
      const trimmed = window.trimSignatureMargins(bitmap);
      if (bitmap.close) bitmap.close();
      return trimmed || original;
    } catch (err) {
      return original;
    }
  };

  function loadBitmap(file) {
    if (typeof createImageBitmap === 'function') {
      return createImageBitmap(file).catch(() => loadViaImg(file));
    }
    return loadViaImg(file);
  }

  function loadViaImg(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('เปิดไฟล์รูปนี้ไม่ได้')); };
      img.src = url;
    });
  }

  // ---------- PIN confirm modal ----------
  let pinResolver = null;
  window.askPin = function (title) {
    return new Promise((resolve) => {
      pinResolver = resolve;
      document.getElementById('pinModalTitle').textContent = title || 'ยืนยันตัวตนด้วย PIN';
      document.getElementById('pinInput').value = '';
      document.getElementById('pinModal').classList.add('show');
      document.getElementById('pinInput').focus();
    });
  };
  window.closePinModal = function (submitted) {
    document.getElementById('pinModal').classList.remove('show');
    if (!submitted && pinResolver) { pinResolver(null); pinResolver = null; }
  };
  window.confirmPin = function () {
    const val = document.getElementById('pinInput').value.trim();
    if (!/^\d{6}$/.test(val)) { window.toast('กรุณากรอก PIN 6 หลัก', 'warning'); return; }
    document.getElementById('pinModal').classList.remove('show');
    if (pinResolver) { pinResolver(val); pinResolver = null; }
  };

  // action buttons that require PIN before POST — pass redirectTo to land somewhere other
  // than a plain reload (e.g. acknowledge sends users back to the dashboard so the
  // "all caught up" confetti in dashboard.js has a place to fire from)
  window.actionWithPin = async function (btn, endpoint, extra, redirectTo) {
    const title = btn.dataset.pinTitle || 'ยืนยันตัวตนด้วย PIN';
    const pin = await window.askPin(title);
    if (!pin) return;
    window.setBtnLoading(btn, 'กำลังบันทึก...');
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ pin }, extra || {})),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'เกิดข้อผิดพลาด');
      if (!redirectTo && !data.warning) { window.location.reload(); return; }
      window.location.href = appendWarn(redirectTo || (window.location.pathname + window.location.search), data.warning);
    } catch (err) {
      window.toast(err.message || 'เกิดข้อผิดพลาด', 'danger');
      window.restoreBtn(btn);
    }
  };

  // ต่อ ?warn=... (หรือ &warn=... ถ้ามี query อยู่แล้ว) ต่อท้าย URL ปลายทาง — ใช้แสดงคำเตือนแบบ
  // ไม่บล็อกการทำงานหลัก (เช่น อนุมัติสำเร็จแต่ประทับตราลง PDF จริงไม่สำเร็จ) หลัง reload/redirect
  function appendWarn(url, warning) {
    if (!warning) return url;
    return url + (url.includes('?') ? '&' : '?') + 'warn=' + encodeURIComponent(warning);
  }

  // simple POST action (no pin) used for reject/return with reason prompt
  window.actionWithReason = async function (btn, endpoint, promptText, extra, redirectTo) {
    const reason = prompt(promptText || 'ระบุเหตุผล');
    if (reason === null) return;
    window.setBtnLoading(btn, 'กำลังบันทึก...');
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ reason }, extra || {})),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'เกิดข้อผิดพลาด');
      if (!redirectTo && !data.warning) { window.location.reload(); return; }
      window.location.href = appendWarn(redirectTo || (window.location.pathname + window.location.search), data.warning);
    } catch (err) {
      window.toast(err.message || 'เกิดข้อผิดพลาด', 'danger');
      window.restoreBtn(btn);
    }
  };

  // ---------- button loading state with a little 📚 flourish (UX Bible Part 21 §13) ----------
  // ---------- พับเครื่องมือเก็บบนจอแคบ (UX: ของที่มาดู ต้องอยู่บนสุด) ----------
  //
  // หน้าเหล่านี้เรนเดอร์ <details class="phone-tools" open> มาเสมอ เพื่อให้จอคอมฯ (และเครื่องที่ปิด
  // JavaScript) ได้ของครบกางอยู่เหมือนเดิม แล้วค่อยพับเฉพาะจอแคบตรงนี้ — ทำกลับด้านด้วย CSS
  // อย่างเดียวไม่ได้ เพราะเนื้อใน <details> ที่ไม่ open ถูกซ่อนด้วยกลไกที่ CSS สั่งให้แสดงกลับไม่ได้
  //
  // ใช้เงื่อนไขตรงข้ามกับ min-width: 900px ของสไตล์ชีตเป๊ะๆ จะได้ไม่มีช่วงกว้างที่ทั้งซ่อนหัวข้อ
  // และพับเนื้อในพร้อมกัน (ซึ่งจะกลายเป็นปุ่มที่หายไปเฉยๆ โดยไม่มีอะไรให้กดเปิด)
  if (!window.matchMedia('(min-width: 900px)').matches) {
    document.querySelectorAll('details.phone-tools[open]').forEach(function (d) { d.removeAttribute('open'); });
  }

  // ---------- จำว่ากล่องเตือนบนหน้าแรกถูกกางหรือพับไว้ ----------
  //
  // กล่องพวกนี้พับมาเป็นค่าเริ่มต้น เพราะมีได้พร้อมกันหลายกองจนดันเนื้อหาจริงลงไปสามหน้าจอ
  // แต่ธุรการที่กำลังไล่เคลียร์กองใดกองหนึ่งอยู่ ต้องไม่ต้องมากดกางใหม่ทุกครั้งที่เปิดหน้าแรก
  //
  // เก็บที่เครื่องผู้ใช้เท่านั้น ไม่ส่งขึ้นเซิร์ฟเวอร์ — เป็นความชอบส่วนตัวของแต่ละเครื่อง ไม่ใช่ข้อมูลงาน
  // ต้องครอบ try/catch ทั้งอ่านและเขียน เพราะโหมดส่วนตัว/เบราว์เซอร์ที่ปิดการเก็บข้อมูลเว็บจะโยน error
  // ตั้งแต่บรรทัดที่เรียก และถ้าไม่ครอบ สคริปต์ทั้งไฟล์จะหยุดทำงานตรงนี้
  document.querySelectorAll('details[data-fold]').forEach(function (box) {
    var key = 'fold:' + box.dataset.fold;
    var saved = null;
    try { saved = localStorage.getItem(key); } catch (err) { saved = null; }
    if (saved === 'open') box.open = true;
    else if (saved === 'shut') box.open = false;
    box.addEventListener('toggle', function () {
      try { localStorage.setItem(key, box.open ? 'open' : 'shut'); } catch (err) { /* เก็บไม่ได้ก็ใช้งานได้ปกติ */ }
    });
  });

  window.setBtnLoading = function (btn, text) {
    if (!btn) return;
    if (btn.dataset.origHtml === undefined) btn.dataset.origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="loading-book" aria-hidden="true">📚</span> ' + (text || 'กำลังบันทึก...');
  };
  window.restoreBtn = function (btn) {
    if (!btn) return;
    btn.disabled = false;
    if (btn.dataset.origHtml !== undefined) btn.innerHTML = btn.dataset.origHtml;
  };

  // ---------- คัดลอกข้อความที่จะส่งเข้ากลุ่มไลน์ ----------
  //
  // ปุ่ม "ส่งเข้าไลน์" เปิดที่อยู่ line.me/R/share ซึ่งเป็นหน้าต่างแชร์ของ "แอป LINE" — บนมือถือที่ติดตั้ง
  // แอปไว้จะเด้งให้เลือกกลุ่มพร้อมข้อความมาให้เลย แต่บนคอมพิวเตอร์ (ซึ่งเป็นเครื่องที่ธุรการใช้ลงทะเบียน
  // จริงๆ) เบราว์เซอร์เปิดได้แค่หน้าเว็บของ LINE ที่บอกให้ไปเปิดในแอป — ไม่มีข้อความอะไรให้คัดลอกเลย
  // งานก็ค้างอยู่แค่นั้น ปุ่มนี้จึงต้องมีคู่กันเสมอ: คัดลอกข้อความเดียวกันนั้นไปวางในกลุ่มไลน์บนคอมได้ตรงๆ
  //
  // ข้อความอยู่ที่ data-share-text ของตัวปุ่มเอง ไม่ได้ประกอบเป็นสตริงในสคริปต์ — ชื่อเรื่องหนังสือมี
  // ทั้งอัญประกาศ วงเล็บ และขึ้นบรรทัดใหม่ ซึ่งพังทันทีถ้าเอาไปแปะกลางโค้ด
  window.copyShareText = async function (btn) {
    if (!btn) return;
    const text = btn.getAttribute('data-share-text') || '';
    const box = document.getElementById(btn.getAttribute('data-share-box') || '');
    const done = 'คัดลอกข้อความแล้ว — ไปวางในกลุ่มไลน์ได้เลย';
    try {
      // ต้องเป็นหน้าเว็บที่ปลอดภัย (https) เท่านั้น ถ้าโรงเรียนติดตั้งเองแล้วเข้าผ่าน http://192.168.x.x
      // ตัวนี้จะใช้ไม่ได้ ต้องตกไปใช้วิธีสำรองด้านล่าง
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        window.toast(done, 'success');
        return;
      }
    } catch (err) { /* ตกไปใช้วิธีสำรอง */ }
    if (!box) { window.toast('คัดลอกไม่สำเร็จ กรุณาเลือกข้อความแล้วคัดลอกเอง', 'warning'); return; }
    // วิธีสำรอง: กางช่องข้อความออกมาแล้วเลือกให้ทั้งหมด อย่างน้อยผู้ใช้กด Ctrl+C ต่อได้ทันที
    // ไม่ต้องไปลากเลือกเอง (และบนมือถือก็แตะค้างแล้วกดคัดลอกได้)
    const details = box.closest('details');
    if (details) details.open = true;
    box.focus();
    box.select();
    box.setSelectionRange(0, 99999);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
    window.toast(ok ? done : 'เลือกข้อความให้แล้ว — กด Ctrl+C เพื่อคัดลอก (บนมือถือแตะค้างแล้วกดคัดลอก)',
      ok ? 'success' : 'info');
  };

  // คัดลอกค่าในช่องที่อ่านอย่างเดียว (ที่อยู่ส่งกลับของ Google, URL webhook ฯลฯ) — ค่าพวกนี้ยาว
  // และต้องถูก "ทุกตัวอักษร" ลากเลือกเองพลาดง่ายมาก โดยเฉพาะบนมือถือ
  //
  // navigator.clipboard มีอยู่บนหน้า http:// ด้วย แต่ writeText จะ reject — ถ้าไม่ดัก แล้วบอกว่า
  // "คัดลอกแล้ว" ผู้ใช้จะไปวางของเปล่า ซึ่งแย่กว่าไม่มีปุ่มเลย โรงเรียนที่ติดตั้งระบบไว้บนเครื่อง
  // ตัวเองแล้วเข้าผ่าน http://192.168.x.x เจอกรณีนี้เต็มๆ จึงต้องมีทางสำรองเสมอ
  window.copyField = async function (id) {
    const el = document.getElementById(id);
    if (!el) return;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(el.value);
        window.toast('คัดลอกแล้ว', 'success');
        return;
      }
    } catch (err) { /* ตกไปใช้วิธีสำรอง */ }
    el.focus();
    el.select();
    el.setSelectionRange(0, 99999);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
    window.toast(ok ? 'คัดลอกแล้ว' : 'เลือกข้อความให้แล้ว — กด Ctrl+C เพื่อคัดลอก (บนมือถือแตะค้างแล้วกดคัดลอก)',
      ok ? 'success' : 'info');
  };

  // ---------- confetti when every task is cleared (UX Bible Part 21 §11) ----------
  // triggered by a hidden marker element the server renders only when the user just
  // acknowledged their last pending item — never replays on a plain revisit with 0 tasks
  window.fireConfetti = function () {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const colors = ['#2059c9', '#17875a', '#b4720a', '#c62b3a', '#6b2fb3'];
    const layer = document.createElement('div');
    layer.className = 'confetti-layer';
    for (let i = 0; i < 40; i++) {
      const piece = document.createElement('span');
      piece.className = 'confetti-piece';
      piece.style.left = Math.random() * 100 + 'vw';
      piece.style.background = colors[i % colors.length];
      piece.style.animationDelay = (Math.random() * 0.3) + 's';
      piece.style.transform = 'rotate(' + Math.floor(Math.random() * 360) + 'deg)';
      layer.appendChild(piece);
    }
    document.body.appendChild(layer);
    setTimeout(function () { layer.remove(); }, 1400);
  };
  if (document.getElementById('celebrateTrigger')) window.fireConfetti();

  // ---------- keyboard shortcut help (discoverable via "?" or the topbar button — the
  // shortcuts themselves existed before but had no way for a user to find out about them) ----------
  const SHORTCUTS = [
    ['Ctrl/Cmd + K', 'ค้นหาเอกสาร'],
    ['Ctrl/Cmd + N', 'รับหนังสือใหม่'],
    ['?', 'แสดงปุ่มลัดนี้'],
    ['Esc', 'ปิดหน้าต่างนี้'],
  ];
  window.toggleShortcutHelp = function (show) {
    let modal = document.getElementById('shortcutModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'shortcutModal';
      modal.className = 'modal-backdrop';
      modal.innerHTML = '<div class="modal">' +
        '<h3>⌨️ ปุ่มลัดคีย์บอร์ด</h3>' +
        '<table>' + SHORTCUTS.map(function (s) {
          return '<tr><td><kbd>' + s[0] + '</kbd></td><td class="text-muted">' + s[1] + '</td></tr>';
        }).join('') + '</table>' +
        '<button class="btn btn-outline btn-block" style="margin-top:1rem" onclick="toggleShortcutHelp(false)">ปิด</button>' +
        '</div>';
      modal.addEventListener('click', function (e) { if (e.target === modal) window.toggleShortcutHelp(false); });
      document.body.appendChild(modal);
    }
    modal.classList.toggle('show', show);
  };

  // ---------- แถวตารางที่กดแล้วเปิดรายการนั้น ----------
  //
  // เดิมทุกตารางในระบบใช้ <tr onclick="location.href='...'"> ตรงๆ ซึ่งพังสี่อย่างพร้อมกัน
  // (ยิงทดสอบด้วยเบราว์เซอร์จริงแล้วทั้งสี่ข้อ):
  //
  //   1. ลากเลือกข้อความในแถว (เช่นจะคัดลอกเลขทะเบียนไปวางในอีเมล) แล้วหน้าเด้งไปหน้าเอกสารทันที
  //      คัดลอกจากทะเบียนไม่ได้เลย และหลุดจากรายการที่กรองไว้ด้วย
  //   2. Ctrl/Cmd+คลิก ไม่เปิดแท็บใหม่ ซ้ำร้ายยังพาแท็บเดิมไปด้วย — ธุรการที่ตั้งใจเปิดหลายฉบับ
  //      พร้อมกันจึงเสียรายการที่กรองไว้ทุกครั้ง
  //   3. คลิกลูกกลิ้ง (เปิดแท็บหลัง) ไม่ทำอะไรเลย
  //   4. ใช้คีย์บอร์ดอย่างเดียวเปิดหนังสือจากทะเบียนไม่ได้เลย — วัดแล้วทะเบียน 50 แถวมีจุดที่
  //      Tab ไปถึงได้ 0 จุด และโปรแกรมอ่านหน้าจอก็ไม่มีอะไรให้ประกาศว่ากดได้
  //
  // ตอนนี้แต่ละแถวมีลิงก์จริง (<a>) อยู่ในช่องแรก ซึ่งแก้ข้อ 2-4 ให้เองตามธรรมชาติของเบราว์เซอร์
  // ส่วนการกดที่ไหนก็ได้ในแถวยังใช้ได้เหมือนเดิม แต่ย้ายมาทำที่นี่เพื่อให้เว้นสามกรณีข้างล่างได้
  document.addEventListener('click', function (e) {
    const row = e.target.closest && e.target.closest('tr[data-href]');
    if (!row) return;
    // ปล่อยให้ลิงก์/ปุ่ม/ช่องติ๊กในแถวทำงานของตัวเอง (รวมลิงก์จริงในช่องแรก ซึ่งเบราว์เซอร์
    // จัดการ Ctrl+คลิก/คลิกลูกกลิ้ง/Enter ให้ถูกต้องอยู่แล้ว)
    if (e.target.closest('a, button, input, select, textarea, label')) return;
    // ปุ่มขวา/ปุ่มกลาง หรือกดปุ่มร่วม = ผู้ใช้ตั้งใจทำอย่างอื่น ไม่ใช่ "เปิดในแท็บนี้"
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    // กำลังลากเลือกข้อความอยู่ — ห้ามเด้งหน้า
    const sel = window.getSelection && window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim()) return;
    window.location.href = row.getAttribute('data-href');
  });

  // ---------- keyboard shortcuts (UI/UX Bible §28) ----------
  /**
   * ผูก <label> เข้ากับช่องกรอกของมันให้อัตโนมัติ
   *
   * ทั้งระบบเขียนฟอร์มเป็น <div class="field"><label>ชื่อช่อง</label><input ...></div> ซึ่ง "ดูเหมือน"
   * ผูกกันแล้วแต่จริงๆ ไม่ได้ผูก เพราะ label ไม่มี for และไม่ได้ครอบ input ไว้ ผลคือแตะที่ตัวหนังสือ
   * ชื่อช่องแล้วไม่มีอะไรเกิดขึ้น — ซึ่งบนมือถือเป็นสิ่งที่คนทำโดยสัญชาตญาณ เพราะตัวหนังสือเป็นเป้าที่
   * ใหญ่และแม่นกว่าตัวช่องมาก (วัดด้วยเบราว์เซอร์จริงแล้วพบว่าไม่มีช่องไหนในระบบผูกไว้เลยสักช่องเดียว)
   *
   * แก้ที่นี่ที่เดียวแทนการไล่เติม for/id ใส่ฟอร์มกว่าร้อยจุด เพราะนอกจากจะพลาดง่ายแล้ว ฟอร์มที่เพิ่ม
   * เข้ามาใหม่วันหลังก็จะลืมอีก — วิธีนี้ครอบคลุมของที่มีอยู่และของใหม่ไปพร้อมกัน
   */
/**
   * บนมือถือ ลิงก์เปิดไฟล์ต้องเปิดในหน้าต่างเดิม ไม่ใช่แท็บใหม่
   *
   * อาการที่โรงเรียนเจอ: กด "เปิดแท็บใหม่" ที่หน้าเอกสารแล้วเด้งออกไปหน้าเข้าสู่ระบบ หรือกดแล้ว
   * ไม่มีอะไรเกิดขึ้นเลย ส่วน "ดูตัวอย่าง" ใช้ได้ปกติ
   *
   * สาเหตุ: ระบบนี้ติดตั้งลงหน้าจอโฮมได้และประกาศ display: standalone (ดู routes/manifest.js)
   * เมื่อเปิดจากไอคอนบนหน้าจอโฮม ลิงก์ที่มี target="_blank" จะกระโดดออกไปเบราว์เซอร์นอกแอป
   * ซึ่งบน iOS เก็บคุกกี้คนละที่กับตัวแอปที่ติดตั้งไว้ แท็บใหม่จึงไม่มีเซสชัน แล้ว /files/:id
   * ซึ่งเป็น requirePage ก็ redirect ไปหน้าเข้าสู่ระบบ = "เด้งออก" ส่วนเบราว์เซอร์ในแอปอย่างของ LINE
   * มักกลืนการเปิดแท็บใหม่ไปเฉยๆ = "กดแล้วไม่มีอะไรเกิดขึ้น"
   *
   * ส่วน "ดูตัวอย่าง" ไม่เจอปัญหาเพราะเป็นรูปที่โหลดอยู่ในหน้าเดิมซึ่งล็อกอินอยู่แล้ว
   *
   * แก้ที่การคลิกจุดเดียว ครอบคลุมทุกปุ่มที่พาไปเปิดไฟล์/พิมพ์ทั้งระบบ รวมถึงปุ่มที่เพิ่มเข้ามาทีหลัง
   * และยังเปิดแท็บใหม่ตามเดิมบนคอมพิวเตอร์ ซึ่งการเทียบเอกสารกับไฟล์คู่กันมีประโยชน์จริง
   */
  (function openFilesInSameTabOnMobile() {
    const mobileLike = () => {
      try {
        return window.matchMedia('(display-mode: standalone)').matches
          || window.navigator.standalone === true
          || window.matchMedia('(pointer: coarse)').matches;
      } catch (e) { return false; }
    };
    if (!mobileLike()) return;
    // ดักตอน capture เพื่อให้ถอด target ทันก่อนเบราว์เซอร์จะเปิดแท็บ แล้วปล่อยให้เดินทางต่อตามปกติ
    document.addEventListener('click', function (e) {
      const a = e.target && e.target.closest && e.target.closest('a[target="_blank"]');
      if (!a) return;
      let url;
      try { url = new URL(a.getAttribute('href'), window.location.href); } catch (err) { return; }
      // ลิงก์ออกนอกระบบ (เช่นคู่มือ หรือหน้าจัดการบัญชีไลน์) ต้องเปิดนอกแอปตามเดิม
      if (url.origin !== window.location.origin) return;
      a.removeAttribute('target');
    }, true);
  })();

    (function linkLabelsToFields() {
    let seq = 0;
    document.querySelectorAll('label:not([for])').forEach(function (label) {
      // label ที่ครอบ input ไว้ในตัวเองอยู่แล้ว (เช่น ช่องติ๊ก) ผูกกันโดยปริยาย ไม่ต้องทำอะไร
      if (label.querySelector('input, select, textarea')) return;
      const box = label.closest('.field') || label.parentElement;
      if (!box) return;
      // ปุ่มไม่นับ (เช่นปุ่ม "แสดง/ซ่อน" ข้างช่องรหัสผ่าน) และช่องที่ซ่อนอยู่ก็ไม่ใช่เป้าของ label
      const control = box.querySelector('input:not([type=hidden]), select, textarea');
      if (!control || control.disabled) return;
      // ต้องเป็นช่องที่อยู่ "หลัง" label ในเอกสารเท่านั้น — กัน .field ที่มีหลาย label ไม่ให้ผูกข้ามกัน
      if (!(label.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
      if (!control.id) control.id = 'f_auto_' + (seq += 1);
      label.htmlFor = control.id;
    });
  })();

  /**
   * ปุ่มดู/ซ่อนรหัสผ่านทุกช่องในระบบ
   *
   * ทำที่เดียวแบบกวาดทั้งหน้า แทนการไล่เติมปุ่มทีละฟอร์ม — ช่องรหัสผ่านกระจายอยู่หลายหน้า
   * (เข้าสู่ระบบ, ตั้งรหัสครั้งแรก, เปลี่ยนรหัสในโปรไฟล์, ลงทะเบียน, ผู้ดูแลตั้งรหัสให้) ถ้าไล่เติมเอง
   * จะตกหล่นและฟอร์มที่เพิ่มมาใหม่วันหลังก็จะลืมอีก วิธีนี้ครอบคลุมทั้งของเดิมและของใหม่
   *
   * ทำไมจำเป็น: รหัสที่ตั้งใหม่ต้องยาวอย่างน้อย 8 ตัวและพิมพ์บนแป้นมือถือ ซึ่งพิมพ์ผิดง่ายมากและ
   * มองไม่เห็นเลยว่าพิมพ์อะไรไป คนจึงตั้งรหัสที่ตัวเองก็ไม่รู้ว่าคืออะไร แล้วล็อกอินกลับเข้าไม่ได้
   */
  (function passwordRevealButtons() {
    function attach(input) {
      if (input.dataset.revealReady) return;
      input.dataset.revealReady = '1';

      const wrap = document.createElement('div');
      wrap.className = 'pw-wrap';
      input.parentNode.insertBefore(wrap, input);
      wrap.appendChild(input);

      const btn = document.createElement('button');
      btn.type = 'button'; // ต้องไม่ใช่ submit ไม่งั้นกดดูรหัสแล้วฟอร์มถูกส่งทันที
      btn.className = 'pw-reveal';
      btn.tabIndex = -1; // ไม่ขวางลำดับ Tab จากช่องรหัสผ่านไปยังปุ่มส่ง
      const sync = () => {
        const shown = input.type === 'text';
        btn.textContent = shown ? '🙈' : '👁️';
        btn.title = shown ? 'ซ่อนรหัส' : 'ดูรหัสที่พิมพ์ไว้';
        btn.setAttribute('aria-label', btn.title);
        btn.setAttribute('aria-pressed', shown ? 'true' : 'false');
      };
      btn.onclick = function () {
        // เก็บตำแหน่งเคอร์เซอร์ไว้ — การสลับ type ทำให้เคอร์เซอร์เด้งไปท้ายช่องทุกครั้ง
        // ซึ่งกวนมากถ้ากำลังแก้ตัวอักษรกลางรหัสอยู่
        const pos = input.selectionStart;
        input.type = input.type === 'password' ? 'text' : 'password';
        sync();
        input.focus();
        try { input.setSelectionRange(pos, pos); } catch (_) { /* บางเบราว์เซอร์ไม่ให้ตั้งกับ type=text ทันที */ }
      };
      sync();
      wrap.appendChild(btn);
    }
    document.querySelectorAll('input[type=password]').forEach(attach);
  })();

  /**
   * ข้อความเตือนของเบราว์เซอร์เป็นภาษาไทย
   *
   * ฟอร์มที่ส่งแบบ <form method="post"> ธรรมดา (หน้าเข้าสู่ระบบ ตั้งรหัสครั้งแรก ลงทะเบียน) พึ่ง
   * required/minlength ของ HTML ซึ่งเบราว์เซอร์จะบล็อกการส่งแล้วขึ้นฟองข้อความตามภาษาของ "เครื่อง"
   * ไม่ใช่ภาษาของเว็บ เครื่องส่วนใหญ่ตั้งเป็นอังกฤษ ครูจึงเห็นแค่ "Please fill out this field."
   * โผล่แวบเดียวแล้วหายไป — ซึ่งอ่านไม่ออกและไม่ได้บอกว่าช่องไหน
   *
   * อาการที่เกิดจริงและเป็นที่มาของการแก้ตรงนี้: ครูกรอกฟอร์มลงทะเบียนครบแล้วใช้ PIN 123456
   * ระบบตีกลับมาว่า PIN เดาง่ายเกินไป ครูแก้ PIN แล้วกด "ส่งคำขอลงทะเบียน" อีกครั้ง — แต่ช่อง
   * รหัสผ่านถูกล้างไปตอนตีกลับ (ตั้งใจ ไม่ส่งรหัสผ่านกลับมาหน้าเว็บ) ครูไม่รู้ เพราะข้อความพูดถึง
   * แต่ PIN พอกดส่ง เบราว์เซอร์บล็อกที่ช่องรหัสผ่านพร้อมฟองภาษาอังกฤษ หน้าจึงไม่ไปไหนเลย
   * กดกี่ครั้งก็เหมือนปุ่มเสีย = "กดส่งแล้วส่งไม่ได้" (ยืนยันด้วยเบราว์เซอร์จริงแล้วว่าเกิดขึ้นตามนี้)
   *
   * ใช้ทั้งระบบ ไม่เฉพาะหน้าลงทะเบียน เพราะทุกฟอร์มที่มี required เจอปัญหาเดียวกันหมด
   */
  (function thaiValidationMessages() {
    function labelOf(el) {
      const lb = el.id ? document.querySelector('label[for="' + CSS.escape(el.id) + '"]') : null;
      // ตัด * และวงเล็บอธิบายออก — ป้ายช่องหลายอันเขียนว่า "รหัสผ่าน (อย่างน้อย 8 ตัวอักษร) *"
      // ซึ่งพออ่านรวมกับข้อความจะกลายเป็น "กรุณากรอกรหัสผ่าน (อย่างน้อย 8 ตัวอักษร)" ที่รุงรัง
      const text = (lb ? lb.textContent : '').replace(/\([^)]*\)/g, '').replace(/\*/g, '').trim();
      if (!text) return 'ช่องนี้';
      // ภาษาไทยเขียนติดกันไม่เว้นวรรค แต่ป้ายที่ขึ้นต้นด้วยอักษรโรมัน/ตัวเลข (เช่น "PIN 6 หลัก")
      // ต้องมีช่องไฟคั่น ไม่งั้นได้ "กรุณากรอกPIN 6 หลัก" ที่อ่านติดกันเป็นคำเดียว
      return (/^[A-Za-z0-9]/.test(text) ? ' ' : '') + text;
    }
    function messageFor(el) {
      const v = el.validity;
      const name = labelOf(el);
      if (v.valueMissing) {
        if (el.tagName === 'SELECT') return 'กรุณาเลือก' + name + 'จากรายการ';
        if (el.type === 'checkbox' || el.type === 'radio') return 'กรุณาเลือก' + name;
        if (el.type === 'file') return 'กรุณาเลือกไฟล์';
        return 'กรุณากรอก' + name;
      }
      if (v.tooShort) return name + ' ต้องมีอย่างน้อย ' + el.minLength + ' ตัวอักษร (ตอนนี้ ' + el.value.length + ' ตัว)';
      if (v.tooLong) return name + ' ยาวเกินกำหนด (ไม่เกิน ' + el.maxLength + ' ตัวอักษร)';
      if (v.typeMismatch) return el.type === 'email' ? 'รูปแบบอีเมลไม่ถูกต้อง เช่น name@example.com' : 'รูปแบบของ' + name + 'ไม่ถูกต้อง';
      if (v.patternMismatch) return 'รูปแบบของ' + name + 'ไม่ถูกต้อง';
      if (v.rangeUnderflow) return name + ' ต้องไม่น้อยกว่า ' + el.min;
      if (v.rangeOverflow) return name + ' ต้องไม่เกิน ' + el.max;
      if (v.stepMismatch || v.badInput) return 'กรุณากรอก' + name + 'ให้ถูกต้อง';
      return '';
    }
    // capture: true — invalid ไม่ bubble ขึ้นถึง document ต้องดักขาลง
    document.addEventListener('invalid', function (e) {
      const el = e.target;
      if (!el || typeof el.setCustomValidity !== 'function') return;
      const msg = messageFor(el);
      if (msg) el.setCustomValidity(msg);
      // เลื่อนช่องแรกที่มีปัญหาให้เห็นเต็มๆ — บนมือถือช่องที่ถูกบล็อกมักอยู่นอกจอ ฟองข้อความจึงโผล่
      // นอกสายตาและดูเหมือนกดปุ่มแล้วไม่มีอะไรเกิดขึ้นเลย
      if (!document.__invalidScrolled) {
        document.__invalidScrolled = true;
        try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) { /* เบราว์เซอร์เก่า */ }
        window.setTimeout(function () { document.__invalidScrolled = false; }, 300);
      }
    }, true);
    // ต้องล้างทุกครั้งที่ผู้ใช้แก้ ไม่งั้น customValidity ที่ตั้งไว้จะค้าง ทำให้ช่องนั้น "ผิดตลอดไป"
    // แล้วฟอร์มจะส่งไม่ออกอีกเลย ซึ่งร้ายแรงกว่าปัญหาเดิมที่กำลังแก้อยู่
    ['input', 'change'].forEach(function (evt) {
      document.addEventListener(evt, function (e) {
        if (e.target && typeof e.target.setCustomValidity === 'function') e.target.setCustomValidity('');
      }, true);
    });
  })();

  /**
   * ช่องวันที่แบบไทย วว/ดด/ปปปป พ.ศ. ครอบทับ <input type="date"> ทุกช่องในระบบ
   *
   * ปัญหา: รูปแบบที่ <input type="date"> แสดง มาจาก "ภาษาของเบราว์เซอร์" ล้วนๆ หน้าเว็บสั่งไม่ได้เลย
   * ไม่ว่าจะตั้ง lang="th" หรือ CSS อะไรก็ตาม เครื่องส่วนใหญ่ตั้งเป็นอังกฤษแบบอเมริกัน ช่องจึงขึ้นเป็น
   * 10/06/2026 = เดือน/วัน/ปี ค.ศ. ซึ่งผิดจากที่ครูไทยอ่าน (06/10/2569) ทั้งลำดับและศักราช
   * และต่อให้ผู้ใช้ไปตั้งเบราว์เซอร์เป็นภาษาไทย ก็ได้แค่ลำดับถูก (06/10/2026) ศักราชยังเป็น ค.ศ. อยู่ดี
   * — ไม่มีทางได้ พ.ศ. จากช่องมาตรฐานเลย ต้องทำช่องเองเท่านั้น
   *
   * ทำไมไม่ทิ้ง <input type="date"> ไปเลย: บนมือถือมันคือตัวเลือกวันที่ของระบบปฏิบัติการ ซึ่งกดง่ายกว่า
   * พิมพ์เองมาก และครูส่วนใหญ่ใช้มือถือ จึงเก็บช่องเดิมไว้ทั้งดุ้น (ยังถือ id/name/value/min/max เหมือนเดิม
   * ทุกประการ) แค่ซ่อนจากสายตา แล้ววางช่องข้อความไทยกับปุ่ม 📅 ไว้ข้างหน้า กด 📅 = เปิดตัวเลือกของเครื่อง
   *
   * ผลข้างเคียงที่ต้องไม่เกิด: โค้ดเดิมทั้งระบบอ่านค่าด้วย element.value แล้วคาดหวัง YYYY-MM-DD
   * (ทั้งฟอร์มที่ POST ตรงๆ ด้วย name= และสคริปต์ที่อ่านด้วย id=) ช่องเดิมจึงยังเป็นเจ้าของค่าจริงเสมอ
   * ช่องไทยเป็นแค่หน้ากาก เขียนค่ากลับลงช่องเดิมแล้วยิง input/change ให้ทุกครั้ง ตัวฟังเดิมจึงทำงานต่อ
   * ได้โดยไม่ต้องแก้อะไรสักจุด
   *
   * required ย้ายมาอยู่ที่ช่องไทย และถอดออกจากช่องเดิม — ช่อง required ที่ถูกซ่อนอยู่ทำให้เบราว์เซอร์
   * ปฏิเสธการ submit แบบเงียบๆ ("invalid form control is not focusable") โดยไม่มีอะไรขึ้นบนจอเลย
   *
   * ถ้าสร้างช่องไทยไม่สำเร็จด้วยเหตุใดก็ตาม ช่องเดิมถูกปล่อยไว้ตามเดิมและยังกรอกได้ปกติ
   */
  (function thaiDateFields() {
    const pad2 = (n) => ('0' + n).slice(-2);

    /** '2026-10-06' -> '06/10/2569' */
    function toThai(iso) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
      return m ? m[3] + '/' + m[2] + '/' + (+m[1] + 543) : '';
    }

    /** '06/10/2569' -> '2026-10-06' (รับ ค.ศ. ด้วย เผื่อคนคุ้นกับช่องเดิม) — ค่าว่าง = อ่านไม่ออก */
    function toIso(text) {
      const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(text || '').trim());
      if (!m) return '';
      const d = +m[1]; const mo = +m[2];
      // ปีเกิน 2400 แปลว่าเป็น พ.ศ. แน่ๆ (ค.ศ. 2400 คือ พ.ศ. 2943 ซึ่งไม่มีใครกรอก)
      const y = +m[3] > 2400 ? +m[3] - 543 : +m[3];
      if (y < 1900 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > 31) return '';
      // 31 ก.พ. ผ่านด่านข้างบนได้ แต่ Date จะเลื่อนไปวันอื่นเงียบๆ — ทวนกลับแล้วไม่ตรงก็ถือว่าไม่มีจริง
      const dt = new Date(Date.UTC(y, mo - 1, d));
      if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
      return y + '-' + pad2(mo) + '-' + pad2(d);
    }

    // พิมพ์ตัวเลขรวดเดียว 06102569 แล้วให้ขีดคั่นขึ้นเอง — ตัดอักขระอื่นทิ้งหมดเพื่อให้ผลเหมือนกันเสมอ
    // ไม่ว่าผู้ใช้จะพิมพ์ขีดเองหรือไม่ (ถ้าปล่อยให้พิมพ์ขีดเองได้ด้วย จะเกิดเคส 6/10/2569 ที่ยาวไม่เท่ากัน
    // แล้วตำแหน่งเคอร์เซอร์เพี้ยนทุกครั้งที่แก้กลางสตริง)
    function mask(v) {
      const d = String(v).replace(/\D/g, '').slice(0, 8);
      if (d.length <= 2) return d;
      if (d.length <= 4) return d.slice(0, 2) + '/' + d.slice(2);
      return d.slice(0, 2) + '/' + d.slice(2, 4) + '/' + d.slice(4);
    }

    function upgrade(native) {
      if (!native || native.type !== 'date' || native.dataset.thaiDate) return;
      try {
        native.dataset.thaiDate = 'on';
        const wrap = document.createElement('span');
        wrap.className = 'thai-date';
        native.parentNode.insertBefore(wrap, native);

        const text = document.createElement('input');
        text.type = 'text';
        text.className = 'thai-date-text';
        text.setAttribute('inputmode', 'numeric');
        text.setAttribute('autocomplete', 'off');
        text.placeholder = 'วว/ดด/ปปปป';
        text.value = toThai(native.value);
        text.setAttribute('aria-label', native.getAttribute('aria-label')
          || 'วันที่ รูปแบบ วัน/เดือน/ปี พ.ศ.');
        if (native.disabled) text.disabled = true;
        if (native.required) { text.required = true; native.required = false; }

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'thai-date-pick';
        btn.textContent = '📅';
        btn.title = 'เลือกจากปฏิทิน';
        btn.setAttribute('aria-label', 'เลือกวันที่จากปฏิทิน');
        if (native.disabled) btn.disabled = true;

        wrap.appendChild(text);
        wrap.appendChild(btn);
        wrap.appendChild(native);
        native.classList.add('thai-date-native');
        // ไม่ให้ tab วิ่งเข้าช่องที่มองไม่เห็น — ผู้ใช้คีย์บอร์ดจะได้ไม่หลงไปอยู่ในช่องที่พิมพ์แล้วไม่เห็นอะไร
        native.tabIndex = -1;

        // ช่องไทย -> ช่องจริง
        const push = () => {
          const iso = toIso(text.value);
          if (text.value && !iso) {
            text.setCustomValidity('วันที่ไม่ถูกต้อง — กรอกเป็น วัน/เดือน/ปี พ.ศ. เช่น 06/10/2569');
          } else {
            text.setCustomValidity('');
          }
          if (native.value === iso) return;
          native.value = iso;
          // ยิงให้ตัวฟังเดิมทุกตัว (ตัวอย่างเลข, คำทวนภาษาไทย, ตัวกรองที่ submit เอง) ทำงานต่อได้
          ['input', 'change'].forEach((evt) => native.dispatchEvent(new Event(evt, { bubbles: true })));
        };
        text.addEventListener('input', () => {
          const atEnd = text.selectionStart === text.value.length;
          const masked = mask(text.value);
          if (masked !== text.value) {
            text.value = masked;
            if (atEnd) text.setSelectionRange(masked.length, masked.length);
          }
          push();
        });
        text.addEventListener('blur', () => {
          // 6/10/2569 -> 06/10/2569 ตอนออกจากช่อง ให้ทุกช่องหน้าตาเหมือนกันเวลากวาดสายตาดูทั้งหน้า
          const iso = toIso(text.value);
          if (iso) text.value = toThai(iso);
          push();
        });

        // ช่องจริง (คนกดเลือกจากปฏิทิน หรือสคริปต์อื่นตั้งค่าให้) -> ช่องไทย
        const pull = () => {
          const shown = toThai(native.value);
          if (text.value !== shown) text.value = shown;
          text.setCustomValidity('');
        };
        ['input', 'change'].forEach((evt) => native.addEventListener(evt, pull));

        btn.addEventListener('click', () => {
          try {
            // showPicker ต้องเรียกจากการกดของผู้ใช้เท่านั้น และเบราว์เซอร์เก่าไม่มี — ถอยไปโฟกัสช่องเดิม
            if (typeof native.showPicker === 'function') { native.showPicker(); return; }
          } catch (err) { /* ตกไปใช้วิธีสำรอง */ }
          native.tabIndex = 0;
          native.classList.remove('thai-date-native');
          native.focus();
        });
      } catch (err) {
        // สร้างไม่สำเร็จ = ปล่อยช่องเดิมไว้ ยังกรอกได้ตามปกติทุกอย่าง ดีกว่าหน้าพังทั้งหน้า
      }
    }

    function sweepFields(root) {
      (root || document).querySelectorAll('input[type=date]').forEach(upgrade);
    }
    sweepFields();
    // แถวที่ถูกสร้างด้วย JavaScript ทีหลัง (มอบหมายหลายฉบับ) ต้องได้ช่องไทยด้วย ไม่งั้นบางแถวเป็นไทย
    // บางแถวเป็นอังกฤษปนกันอยู่ในฟอร์มเดียว ซึ่งสับสนกว่าเป็นอังกฤษทั้งหมดเสียอีก
    if (window.MutationObserver) {
      new MutationObserver((records) => {
        for (const rec of records) {
          for (const node of rec.addedNodes) {
            if (node.nodeType !== 1) continue;
            if (node.matches && node.matches('input[type=date]')) upgrade(node);
            else sweepFields(node);
          }
        }
      }).observe(document.body, { childList: true, subtree: true });
    }
  })();

  /**
   * ทวนวันที่ที่เลือกเป็นภาษาไทย พ.ศ. ใต้ช่องวันที่ทุกช่องในระบบ
   *
   * ปัญหา: <input type="date"> แสดงผลตาม "ภาษาของเครื่อง" ไม่ใช่ภาษาของเว็บ และเราสั่งไม่ได้เลย
   * เครื่องส่วนใหญ่ตั้งเป็นอังกฤษแบบอเมริกัน ช่องจึงขึ้นเป็น 09/18/2026 = เดือน/วัน/ปี ค.ศ.
   * ซึ่งผิดจากที่ครูไทยอ่าน (วัน/เดือน/ปี พ.ศ.) ถึงสองชั้นซ้อนกัน:
   *
   *   - 05/06/2026 อ่านได้ทั้ง 5 มิ.ย. และ 6 พ.ค. โดยไม่มีอะไรบอกว่าอันไหน ลงวันที่ผิดทั้งฉบับ
   *     แล้วไม่มีใครรู้ เพราะหน้าอื่นๆ แสดงเป็นไทยหมด กว่าจะเจอก็ตอนหนังสือออกไปแล้ว
   *   - 2026 คือ ค.ศ. แต่ครูคิดเป็น พ.ศ. การกรอก 2569 ลงไปตรงๆ ถูกกันไว้ที่ฝั่งเซิร์ฟเวอร์แล้ว
   *     (ดู normalizeDate) แต่ "กันไม่ให้พิมพ์ผิด" กับ "อ่านค่าที่เลือกไว้ออก" เป็คนละเรื่องกัน
   *
   * แก้ที่เดียวแบบกวาดทั้งระบบ เพราะช่องวันที่มี 13 จุดกระจายอยู่ (ลงทะเบียนหนังสือ ใบลา มอบหมาย
   * รักษาการแทน ตัวกรอง สรุปงานประจำวัน) ถ้าไล่เติมทีละหน้าจะตกหล่นและของใหม่วันหลังก็ลืมอีก
   * เดิมมีทำไว้จุดเดียวที่หน้าสรุปงานประจำวัน — ย้ายมารวมที่นี่แล้ว
   *
   * ขึ้นเฉพาะเมื่อช่องมีค่า — ช่องที่เว้นว่างไว้ (ตัวกรอง, กำหนดเสร็จที่ไม่บังคับ) จึงไม่มีอะไรโผล่มา
   * ทำให้หน้าไม่รกและความสูงของแถวไม่กระโดดตั้งแต่ยังไม่ได้กรอกอะไร
   *
   * ประกอบข้อความเองจากตารางชื่อเดือน/วัน ไม่ใช้ toLocaleDateString('th-TH') เพราะตัวนั้นพึ่งข้อมูล
   * ภาษาไทยในเบราว์เซอร์ของเครื่องผู้ใช้ ถ้าเครื่องไหนไม่มี จะเงียบๆ กลายเป็นปี ค.ศ. ภาษาอังกฤษ
   * ซึ่งคือสิ่งที่กำลังแก้อยู่พอดี — ตารางนี้ให้ผลเหมือนกันทุกเครื่องเสมอ
   */
  (function thaiDateEcho() {
    const MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
      'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
    const DOW = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];

    function thaiText(value) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
      if (!m) return '';
      const y = +m[1]; const mo = +m[2]; const d = +m[3];
      // อ่านเป็นวันที่ตามปฏิทินตรงๆ (UTC ล้วน) ไม่ให้โซนเวลาของเครื่องผู้ใช้ทำให้วันเลื่อนไปหนึ่งวัน
      const dt = new Date(Date.UTC(y, mo - 1, d));
      // วันที่ที่ไม่มีอยู่จริง (30 ก.พ.) Date จะเลื่อนไปวันอื่นเงียบๆ — ทวนกลับแล้วไม่ตรงก็ไม่ต้องแสดง
      if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
      return 'วัน' + DOW[dt.getUTCDay()] + 'ที่ ' + d + ' ' + MONTHS[mo - 1] + ' พ.ศ. ' + (y + 543);
    }

    function sync(input) {
      if (!input || input.type !== 'date') return;
      const text = thaiText(input.value);
      // ช่องวันที่ถูกห่อด้วย .thai-date (ดู thaiDateFields) ซึ่งเป็น inline-flex — ถ้าแปะคำทวนต่อท้าย
      // ตัวช่องตรงๆ มันจะกลายเป็นลูกของ flex แล้วไปเรียงอยู่ "ข้างขวา" ของช่องแทนที่จะอยู่ใต้ช่อง
      // จึงต้องยึดกับกล่องห่อทั้งก้อนเสมอ (ช่องที่ยังไม่ถูกห่อก็ยึดกับตัวช่องตามเดิม)
      const anchor = (input.closest && input.closest('.thai-date')) || input;
      let echo = anchor.nextElementSibling;
      if (!echo || !echo.classList.contains('thai-date-echo')) {
        if (!text) return; // ยังไม่มีค่า ก็ยังไม่ต้องสร้างอะไรทิ้งไว้
        echo = document.createElement('div');
        echo.className = 'help-text thai-date-echo';
        anchor.parentNode.insertBefore(echo, anchor.nextSibling);
      }
      echo.textContent = text ? '📅 ' + text : '';
    }

    function sweep(root) {
      (root || document).querySelectorAll('input[type=date]').forEach(sync);
    }

    sweep();
    // ช่องวันที่บางช่องถูกสร้างด้วย JavaScript ทีหลัง (แถวมอบหมายหลายฉบับ) และถูกสร้างใหม่ทั้งก้อน
    // ทุกครั้งที่แก้ — ตัวเฝ้าดูจึงจำเป็น ไม่งั้นแถวที่เพิ่งเพิ่มจะไม่มีคำทวนจนกว่าจะไปแตะช่องนั้น
    if (window.MutationObserver) {
      new MutationObserver(function (records) {
        for (const rec of records) {
          for (const node of rec.addedNodes) {
            if (node.nodeType !== 1) continue;
            if (node.matches && node.matches('input[type=date]')) sync(node);
            else sweep(node);
          }
        }
      }).observe(document.body, { childList: true, subtree: true });
    }
    ['input', 'change'].forEach(function (evt) {
      document.addEventListener(evt, function (e) {
        if (e.target && e.target.tagName === 'INPUT' && e.target.type === 'date') sync(e.target);
      }, true);
    });
  })();

  // Ctrl/Cmd+K -> focus search. Ctrl/Cmd+N -> new document (note: some browsers reserve
  // Ctrl+N for "new window" and never deliver the keydown event to the page at all — no
  // workaround exists for that case, it's a browser-level reservation, not a bug here).
  document.addEventListener('keydown', function (e) {
    const mod = e.ctrlKey || e.metaKey;
    if (mod) {
      if (e.key === 'k' || e.key === 'K') {
        const input = document.getElementById('globalSearchInput');
        if (input) { e.preventDefault(); input.focus(); input.select(); }
      } else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        window.location.href = '/documents/new?direction=incoming';
      }
      return;
    }
    if (e.key === '?') {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;
      e.preventDefault();
      window.toggleShortcutHelp(true);
    } else if (e.key === 'Escape') {
      window.toggleShortcutHelp(false);
    }
  });
})();
