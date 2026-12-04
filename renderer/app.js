// UI digenerate dari daftar tool di tools.js. Pakai textContent (bukan innerHTML): nama file tidak dipercaya.
// Dua jenis tampilan: daftar file (Merge, JPG to PDF) dan grid halaman dengan pratinjau langsung (tool lain).
import * as pdfjs from '../node_modules/pdfjs-dist/legacy/build/pdf.min.mjs';

const NM = '../node_modules/pdfjs-dist/';
const url = (p) => new URL(NM + p, import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = url('legacy/build/pdf.worker.min.mjs');
const PDF_OPTS = {
  isEvalSupported: false, // CSP melarang eval
  standardFontDataUrl: url('standard_fonts/'),
  cMapUrl: url('cmaps/'), cMapPacked: true,
  wasmUrl: url('wasm/'), iccUrl: url('iccs/'),
};

const h = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  kids.forEach((k) => e.append(k));
  return e;
};
const $ = (id) => document.getElementById(id);
const fileName = (p) => p.split(/[\\/]/).pop();
const dirOf = (p) => p.slice(0, Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/')));
const stem = (n) => n.replace(/\.[^.]+$/, '');
const isPdf = (p) => /\.pdf$/i.test(p);
const dpr = () => window.devicePixelRatio || 1;
let progEl = null; // elemen teks progres proses yang sedang berjalan
api.onProgress((t) => { if (progEl) progEl.textContent = t; });
const spinner = (white = false) => h('span', { className: white ? 'spin white' : 'spin' });

/* ---------- Render halaman (pdf.js) ---------- */

let token = 0;                    // naik tiap ganti tool: membatalkan render yang masih antre
const docs = new Map();           // path -> Promise<dokumen | null> (null = tidak terbaca / terkunci)
let blobUrls = [];                // URL gambar, dilepas saat ganti tool

const locked = new Set();         // path yang butuh password untuk dibuka
function loadDoc(path, password) {
  if (password !== undefined || !docs.has(path)) {
    docs.set(path, api.read(path).then((data) => pdfjs.getDocument({ data, password, ...PDF_OPTS }).promise)
      .then((d) => { locked.delete(path); return d; })
      .catch((e) => {
        if (e.name === 'PasswordException') locked.add(path);
        else console.error('Preview gagal:', e.name, e.message, e.details || '');
        return null;
      }));
  }
  return docs.get(path);
}

// Gambar halaman n ke canvas selebar maxW (dan setinggi maxH), diputar extraRot derajat dari rotasi aslinya.
// Mengembalikan ukuran CSS hasil dan ukuran halaman dalam point (pt).
async function drawPage(doc, n, canvas, maxW, maxH = Infinity, extraRot = 0) {
  const page = await doc.getPage(n);
  const rotation = (page.rotate + extraRot) % 360;
  const base = page.getViewport({ scale: 1, rotation });
  const scale = Math.min(maxW / base.width, maxH / base.height);
  const vp = page.getViewport({ scale: scale * dpr(), rotation });
  canvas.width = Math.floor(vp.width);
  canvas.height = Math.floor(vp.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  return { w: vp.width / dpr(), h: vp.height / dpr(), pt: { w: base.width, h: base.height } };
}

// Antrean render thumbnail, satu per satu. Hanya elemen yang sedang dekat layar yang dikerjakan, yang paling atas
// dulu. Elemen yang sudah keluar layar sebelum sempat dirender dilewati, jadi scroll cepat di PDF ratusan
// halaman tidak menumpuk antrean (dulu: loncat ke halaman terakhir menunggu semua halaman yang terlewati).
const jobs = new Map();   // elemen -> { el, fn, t, visible, stale }
const wanted = new Set(); // job yang dekat layar dan perlu dirender
let busy = false;
const io = new IntersectionObserver((entries) => {
  for (const en of entries) {
    const j = jobs.get(en.target);
    if (!j) continue;
    j.visible = en.isIntersecting;
    if (j.visible && j.stale) wanted.add(j); else wanted.delete(j);
  }
  pump();
}, { rootMargin: '300px' });

// Daftarkan fn agar dijalankan saat el mendekati layar. Mengembalikan job (untuk restale).
function lazy(el, fn) {
  const j = { el, fn, t: token, visible: false, stale: true };
  jobs.set(el, j);
  io.observe(el);
  return j;
}
// Tandai job perlu dirender ulang (mis. sudut putar berubah); dikerjakan bila sedang/ketika terlihat.
function restale(j) {
  j.stale = true;
  if (j.visible) { wanted.add(j); pump(); }
}
function resetJobs() {
  io.disconnect();
  jobs.clear();
  wanted.clear();
}

async function pump() {
  if (busy) return;
  busy = true;
  try {
    while (wanted.size) {
      let best = null, bestKey = Infinity;
      for (const j of wanted) {
        const r = j.el.getBoundingClientRect();
        const inView = r.bottom > 0 && r.top < innerHeight;
        const key = inView ? Math.max(r.top, 0) : 1e6 + Math.min(Math.abs(r.top), Math.abs(r.bottom - innerHeight));
        if (key < bestKey) { best = j; bestKey = key; }
      }
      wanted.delete(best);
      if (best.t !== token) continue;
      best.stale = false;
      try { await best.fn(); } catch (e) { console.error('Render gagal:', e.message); }
    }
  } finally {
    busy = false;
  }
}

/* ---------- Gambar overlay pratinjau (meniru hasil di tools.js) ---------- */

// Ukuran canvas disesuaikan (sekaligus menghapus isi lama); mengembalikan context dan skala point -> piksel.
function overlayCtx(cv, w, hh, pt) {
  cv.width = Math.round(w * dpr());
  cv.height = Math.round(hh * dpr());
  return [cv.getContext('2d'), (w / pt.w) * dpr()];
}

// Teks Helvetica Bold abu-abu, diagonal 45 derajat, di tengah halaman.
function drawWatermark(cv, w, hh, pt, text, size, opacity) {
  const [ctx, k] = overlayCtx(cv, w, hh, pt);
  if (!text.trim() || !(size > 0)) return;
  ctx.translate(cv.width / 2, cv.height / 2);
  ctx.rotate(-Math.PI / 4);
  ctx.font = `bold ${size * k}px Helvetica, Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = `rgba(128,128,128,${Math.min(Math.max(opacity || 0, 0), 1)})`;
  ctx.fillText(text, 0, 0);
}

// Nomor 10 pt, 24 pt dari bawah, margin samping 36 pt.
function drawNumber(cv, w, hh, pt, text, pos) {
  const [ctx, k] = overlayCtx(cv, w, hh, pt);
  if (!text) return;
  ctx.font = `${10 * k}px Helvetica, Arial, sans-serif`;
  const tw = ctx.measureText(text).width;
  const x = pos === 'left' ? 36 * k : pos === 'right' ? cv.width - 36 * k - tw : (cv.width - tw) / 2;
  ctx.fillStyle = '#000';
  ctx.fillText(text, x, cv.height - 24 * k);
}

// Margin yang dibuang digelapkan, area yang tersisa diberi garis tepi. m = [atas, kanan, bawah, kiri] dalam pt.
function drawCrop(cv, w, hh, pt, m) {
  const [ctx, k] = overlayCtx(cv, w, hh, pt);
  if (!m) return;
  const [t, r, b, l] = m.map((v) => Math.max(0, v || 0) * k);
  const W = cv.width, H = cv.height;
  ctx.fillStyle = 'rgba(20,22,30,.5)';
  if (W - l - r <= 0 || H - t - b <= 0) { ctx.fillRect(0, 0, W, H); return; }
  ctx.fillRect(0, 0, W, t);
  ctx.fillRect(0, H - b, W, b);
  ctx.fillRect(0, t, l, H - t - b);
  ctx.fillRect(W - r, t, r, H - t - b);
  ctx.strokeStyle = '#e5483a';
  ctx.lineWidth = Math.max(1, dpr());
  ctx.strokeRect(l, t, W - l - r, H - t - b);
}

// Tanda tangan: posisi dan ukuran sama dengan tool sign di tools.js (margin 36 pt, tinggi maksimal setengah halaman).
function drawSignature(cv, w, hh, pt, img, pos, pct) {
  const [ctx, k] = overlayCtx(cv, w, hh, pt);
  if (!img) return;
  let sw = (pt.w * Math.min(Math.max(pct || 25, 5), 80)) / 100, sh = (sw * img.height) / img.width;
  if (sh > pt.h / 2) { sh = pt.h / 2; sw = (sh * img.width) / img.height; }
  const m = 36;
  const x = pos[0] === 'l' ? m : pos[0] === 'r' ? pt.w - sw - m : (pt.w - sw) / 2;
  const y = pos[1] === 't' ? m : pos[1] === 'b' ? pt.h - sh - m : (pt.h - sh) / 2; // dari atas
  ctx.drawImage(img, x * k, y * k, sw * k, sh * k);
}

// Area redact (pecahan 0..1 dari kiri-atas): digambar hitam pekat, persis seperti hasil akhir.
function drawRedact(cv, w, hh, pt, list) {
  const [ctx] = overlayCtx(cv, w, hh, pt);
  ctx.fillStyle = '#000';
  for (const b of list || []) ctx.fillRect(b[0] * cv.width, b[1] * cv.height, (b[2] - b[0]) * cv.width, (b[3] - b[1]) * cv.height);
}

// Edit: ukuran kotak pembatas item (pecahan 0..1). Teks diukur dalam satuan point supaya tidak tergantung ukuran layar.
const FAM = { sans: 'Helvetica, Arial, sans-serif', serif: '"Times New Roman", Times, serif', mono: '"Courier New", Courier, monospace' };
const fontCss = (it, px) => `${it.italic ? 'italic ' : ''}${it.bold ? 'bold ' : ''}${px}px ${FAM[it.font || 'sans']}`;
const mctx = h('canvas').getContext('2d');
function bbOf(it, pt) {
  if (it.t === 'text') {
    mctx.font = fontCss(it, it.size);
    const lines = it.text.split('\n'), mw = Math.max(...lines.map((l) => mctx.measureText(l).width));
    const b = [it.x, it.y, it.x + mw / pt.w, it.y + (lines.length * 1.2 * it.size) / pt.h], c = it.cover;
    return c ? [Math.min(b[0], c.x), Math.min(b[1], c.y), Math.max(b[2], c.x + c.w), Math.max(b[3], c.y + c.h)] : b;
  }
  if (it.t === 'draw') {
    const xs = it.pts.map((q) => q[0]), ys = it.pts.map((q) => q[1]), m = (it.width / 2) / pt.w;
    return [Math.min(...xs) - m, Math.min(...ys) - m, Math.max(...xs) + m, Math.max(...ys) + m];
  }
  return [it.x, it.y, it.x + it.w, it.y + it.h];
}

// Item Edit digambar sama dengan hasil akhir; sel = indeks item terpilih (hanya di viewer), skip = item yang sedang diketik.
function drawEdit(cv, w, hh, pt, list, sel, skip, imgs, runs) {
  const [ctx, k] = overlayCtx(cv, w, hh, pt);
  const W = cv.width, H = cv.height;
  (list || []).forEach((it) => {
    if (it.cover) { ctx.fillStyle = it.cover.color; ctx.fillRect(it.cover.x * W, it.cover.y * H, it.cover.w * W, it.cover.h * H); }
    if (it === skip) return;
    ctx.save();
    if (it.t === 'text') {
      ctx.font = fontCss(it, it.size * k);
      ctx.fillStyle = it.color;
      it.text.split('\n').forEach((ln, j) => ctx.fillText(ln, it.x * W, it.y * H + it.size * k * (0.8 + j * 1.2)));
    } else if (it.t === 'rect') {
      ctx.strokeStyle = it.color; ctx.fillStyle = it.color; ctx.lineWidth = it.width * k;
      if (it.fill) ctx.fillRect(it.x * W, it.y * H, it.w * W, it.h * H);
      else ctx.strokeRect(it.x * W, it.y * H, it.w * W, it.h * H);
    } else if (it.t === 'hl') {
      ctx.globalAlpha = 0.35; ctx.fillStyle = it.color;
      ctx.fillRect(it.x * W, it.y * H, it.w * W, it.h * H);
    } else if (it.t === 'draw') {
      ctx.strokeStyle = it.color; ctx.lineWidth = it.width * k; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath();
      it.pts.forEach((q, j) => (j ? ctx.lineTo(q[0] * W, q[1] * H) : ctx.moveTo(q[0] * W, q[1] * H)));
      ctx.stroke();
    } else if (imgs[it.img]?.complete) {
      ctx.drawImage(imgs[it.img], it.x * W, it.y * H, it.w * W, it.h * H);
    }
    ctx.restore();
  });
  if (runs) { // mode Edit teks: tandai teks asli yang bisa diklik
    ctx.save(); ctx.strokeStyle = 'rgba(60,130,246,.75)'; ctx.lineWidth = dpr();
    runs.forEach((r) => ctx.strokeRect(r.cover.x * W, r.cover.y * H, r.cover.w * W, r.cover.h * H));
    ctx.restore();
  }
  const s = list?.[sel];
  if (s) {
    const b = bbOf(s, pt), x = b[0] * W, y = b[1] * H, bw = (b[2] - b[0]) * W, bh = (b[3] - b[1]) * H;
    ctx.strokeStyle = '#e5483a'; ctx.lineWidth = 2 * dpr(); ctx.setLineDash([6, 4]);
    ctx.strokeRect(x - 3, y - 3, bw + 6, bh + 6);
    if (s.t === 'rect' || s.t === 'hl' || s.t === 'img') { ctx.setLineDash([]); ctx.fillStyle = '#e5483a'; ctx.fillRect(x + bw - 4 * dpr(), y + bh - 4 * dpr(), 10 * dpr(), 10 * dpr()); }
  }
}

// Kotak gambar tanda tangan. Hasil (PNG transparan, dipotong pas) ditulis ke input tersembunyi hid.
function signaturePad(hid) {
  const cv = h('canvas', { className: 'sigpad', width: 640, height: 240 });
  const ctx = cv.getContext('2d');
  ctx.lineWidth = 4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111a4a';
  let down = false, box = null;
  const pos = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * (cv.width / r.width), (e.clientY - r.top) * (cv.height / r.height)]; };
  const grow = ([x, y]) => { box = box ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)] : [x, y, x, y]; };
  const emit = () => { hid.dispatchEvent(new Event('input')); };
  cv.onpointerdown = (e) => { down = true; cv.setPointerCapture(e.pointerId); const p = pos(e); grow(p); ctx.beginPath(); ctx.moveTo(...p); ctx.lineTo(p[0] + 0.1, p[1]); ctx.stroke(); };
  cv.onpointermove = (e) => { if (!down) return; const p = pos(e); grow(p); ctx.lineTo(...p); ctx.stroke(); };
  cv.onpointerup = () => {
    if (!down) return;
    down = false;
    const pad = 6, [x0, y0, x1, y1] = [Math.max(box[0] - pad, 0), Math.max(box[1] - pad, 0), Math.min(box[2] + pad, cv.width), Math.min(box[3] + pad, cv.height)];
    const out = h('canvas', { width: Math.max(1, Math.round(x1 - x0)), height: Math.max(1, Math.round(y1 - y0)) });
    out.getContext('2d').drawImage(cv, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    hid.value = out.toDataURL('image/png');
    emit();
  };
  const clear = h('button', { className: 'btn', type: 'button', textContent: 'Hapus', onclick: () => { ctx.clearRect(0, 0, cv.width, cv.height); box = null; hid.value = ''; emit(); } });
  return [cv, h('div', { className: 'row mt' }, clear, h('span', { className: 'muted', textContent: 'Gambar dengan mouse atau layar sentuh' }))];
}

/* ---------- Compare: selisih visual dua halaman ---------- */

const THRESH = { high: 16, normal: 40, low: 90 }; // selisih warna per kanal (0-255) yang dianggap beda

// Bandingkan canvas A dan B (B diskalakan ke ukuran A). Mengembalikan canvas selisih (B pudar + piksel beda merah).
function diffPages(cA, cB, thr) {
  const W = cA.width, H = cA.height;
  const a = cA.getContext('2d').getImageData(0, 0, W, H).data;
  const tmp = h('canvas', { width: W, height: H });
  const tc = tmp.getContext('2d');
  tc.drawImage(cB, 0, 0, W, H);
  const b = tc.getImageData(0, 0, W, H).data;
  const diff = h('canvas', { width: W, height: H });
  const ctx = diff.getContext('2d');
  ctx.drawImage(cB, 0, 0, W, H);
  ctx.fillStyle = 'rgba(255,255,255,.65)';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#e5483a';
  let n = 0;
  for (let i = 0, p = 0; i < a.length; i += 4, p++) {
    if (Math.abs(a[i] - b[i]) > thr || Math.abs(a[i + 1] - b[i + 1]) > thr || Math.abs(a[i + 2] - b[i + 2]) > thr) {
      n++;
      ctx.fillRect((p % W) - 1, Math.floor(p / W) - 1, 3, 3);
    }
  }
  return { diff, n, pct: (n / (W * H)) * 100 };
}

/* ---------- Preview besar (klik thumbnail) ---------- */

let overlay = null; // { rotation(n), paint(cv, w, h, pt, n) } milik tool aktif; null = tanpa pratinjau langsung

const viewer = $('viewer');
const vCanvas = h('canvas');
const vOver = h('canvas');
const vLabel = h('span');
const vPrev = h('button', { className: 'btn', textContent: '‹', title: 'Sebelumnya (←)' });
const vNext = h('button', { className: 'btn', textContent: '›', title: 'Berikutnya (→)' });
const vClose = h('button', { className: 'btn', textContent: 'Tutup (Esc)' });
const vWrap = h('div', { className: 'vwrap' }, vCanvas, vOver);
const vTools = h('div', { className: 'vtools' }); // bilah alat milik tool aktif (Edit)
viewer.append(h('div', { className: 'vbar' }, vTools, vPrev, vLabel, vNext, vClose), vWrap);
let vInfo = null;                    // { w, h, pt, n } halaman yang sedang tampil, untuk menggambar ulang overlay
let vs = null;                       // { doc, n }
let vq = Promise.resolve();          // render viewer satu per satu (satu canvas tidak boleh dirender bersamaan)

function showViewerPage() {
  if (!vs) return;
  overlay?.editor?.flush();
  vTools.replaceChildren(...(overlay?.editor ? [overlay.editor.toolbar] : []));
  vLabel.textContent = `${vs.n} / ${vs.doc.numPages}`;
  vPrev.disabled = vs.n <= 1;
  vNext.disabled = vs.n >= vs.doc.numPages;
  vq = vq.then(async () => {
    if (!vs) return;
    const { doc, n } = vs;
    const size = await drawPage(doc, n, vCanvas, Math.min(innerWidth - 80, 900), innerHeight - 110, overlay ? overlay.rotation(n) : 0);
    vCanvas.style.width = `${size.w}px`;
    vCanvas.style.height = `${size.h}px`;
    vOver.style.width = vCanvas.style.width;
    vOver.style.height = vCanvas.style.height;
    vInfo = { w: size.w, h: size.h, pt: size.pt, n };
    vWrap.classList.toggle('edit', Boolean(overlay?.edit || overlay?.editor));
    overlay?.editor?.page(n);
    if (overlay) vPaint();
    else vOver.width = 0;
  }).catch(() => {});
}

// Gambar ulang overlay viewer; rubber = kotak yang sedang diseret (pecahan 0..1).
function vPaint(rubber) {
  if (!overlay || !vInfo) return;
  overlay.paint(vOver, vInfo.w, vInfo.h, vInfo.pt, vInfo.n, true);
  if (!rubber) return;
  const ctx = vOver.getContext('2d');
  ctx.strokeStyle = '#e5483a';
  ctx.lineWidth = 2 * dpr();
  ctx.setLineDash([6, 4]);
  ctx.strokeRect(rubber[0] * vOver.width, rubber[1] * vOver.height, (rubber[2] - rubber[0]) * vOver.width, (rubber[3] - rubber[1]) * vOver.height);
}

// Tool dengan overlay.edit (Redact): seret untuk menambah area, klik area untuk menghapusnya.
let vDrag = null;
const vPos = (e) => {
  const r = vCanvas.getBoundingClientRect();
  return [Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1), Math.min(Math.max((e.clientY - r.top) / r.height, 0), 1)];
};
const vBox = ([a, b]) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
let vEd = false; // pointer sedang dipegang editor (overlay.editor)
vWrap.onpointerdown = (e) => {
  if (!vInfo || e.target.tagName === 'TEXTAREA') return;
  if (overlay?.editor) {
    vEd = overlay.editor.down(vPos(e), e, vInfo);
    if (vEd) vWrap.setPointerCapture(e.pointerId);
    return;
  }
  if (!overlay?.edit) return;
  const p = vPos(e);
  const hit = overlay.edit.get(vInfo.n).findIndex((b) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3]);
  if (hit >= 0) { overlay.edit.remove(vInfo.n, hit); vPaint(); return; }
  vDrag = [p, p];
  vWrap.setPointerCapture(e.pointerId);
};
vWrap.onpointermove = (e) => {
  if (vEd) { overlay.editor.move(vPos(e), e, vInfo); return; }
  if (!vDrag) return;
  vDrag[1] = vPos(e);
  vPaint(vBox(vDrag));
};
vWrap.onpointerup = (e) => {
  if (vEd) { vEd = false; overlay.editor.up(vPos(e), e, vInfo); return; }
  if (!vDrag) return;
  const b = vBox(vDrag);
  vDrag = null;
  if (b[2] - b[0] > 0.005 && b[3] - b[1] > 0.005) overlay.edit.add(vInfo.n, b);
  vPaint();
};
vWrap.ondblclick = (e) => { if (overlay?.editor && vInfo) overlay.editor.dbl(vPos(e), vInfo); };
async function openViewer(path, n = 1) {
  const doc = await loadDoc(path);
  if (!doc) return;
  vs = { doc, n };
  viewer.hidden = false;
  showViewerPage();
}
const step = (d) => { if (vs && vs.n + d >= 1 && vs.n + d <= vs.doc.numPages) { vs.n += d; showViewerPage(); } };
vPrev.onclick = () => step(-1);
vNext.onclick = () => step(1);
vClose.onclick = () => { overlay?.editor?.close(); viewer.hidden = true; vs = null; };
viewer.onclick = (e) => { if (e.target === viewer) vClose.onclick(); };
document.addEventListener('keydown', (e) => {
  if (viewer.hidden) return;
  if (overlay?.editor?.key(e)) { e.preventDefault(); return; }
  if (e.key === 'Escape') vClose.onclick();
  if (e.key === 'ArrowLeft') step(-1);
  if (e.key === 'ArrowRight') step(1);
});

/* ---------- Halaman tool ---------- */

const HAS_OVERLAY = new Set(['watermark', 'pagenumbers', 'crop', 'sign', 'redact', 'edit']);
const blank = () => ({ on: null, label: {}, order: {}, color: {}, bad: false, hint: '' });
const groupColor = (g) => `hsl(${(g * 67 + 8) % 360} 65% 48%)`;

function show(tool, navBtn) {
  token++;
  resetJobs();
  docs.forEach((p) => p.then((d) => d?.loadingTask.destroy()));
  docs.clear();
  blobUrls.forEach((u) => URL.revokeObjectURL(u));
  blobUrls = [];
  vClose.onclick();
  overlay = null;
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b === navBtn));

  let files = [];       // path file terpilih
  let outDir = null;    // null = folder file pertama
  let soffice = null;   // path LibreOffice (tool Office)
  let boxes = {};       // Redact: halaman -> [[x0,y0,x1,y1], ...] (pecahan 0..1)
  const boxInfo = h('div', { className: 'hint' });
  const boxCount = () => Object.values(boxes).reduce((a, l) => a + l.length, 0);
  let items = {}, sel = null, editing = null; // Edit: halaman -> [item], item terpilih {n, i}, textarea yang aktif
  const imgEls = [];                           // elemen Image per gambar yang disisipkan (item.img = indeks)
  const imgData = [];                          // data URL-nya, dikirim ke server saat simpan
  const editCount = () => Object.values(items).reduce((a, l) => a + l.length, 0);
  const runsCache = new Map();                 // halaman -> potongan teks asli (dari pdf.js) yang bisa diedit
  let nameDirty = false;
  const inputs = {};
  const kind = tool.preview;                 // jenis pratinjau langsung, atau undefined
  let numPages = 0, entries = [], st = blank(), timer = 0, sigImg = null;
  const v = (k) => (inputs[k] ? inputs[k].value : '');

  const filesBox = h('div');
  const drop = h('button', { className: 'drop', type: 'button' },
    h('strong', { textContent: 'Seret file ke sini' }),
    `atau klik untuk memilih ${{ image: 'gambar (JPG/PNG)', office: 'dokumen Word/Excel/PowerPoint' }[tool.accept] || 'PDF'}${tool.multi ? ', bisa lebih dari satu' : ''}`);
  const addBtn = h('button', { className: 'addrow', type: 'button', textContent: '+ Tambah file lagi (atau seret ke sini)' });
  const msg = h('div');

  // Opsi tool
  const fieldEls = tool.fields.map((f) => {
    if (f.type === 'boxes' || f.type === 'items') {
      const hid = h('input', { type: 'hidden', value: '{}' });
      inputs[f.key] = hid;
      return h('div', { className: 'field wide' }, h('span', { textContent: f.label }), h('div', { className: 'muted', textContent: f.help }), boxInfo, hid);
    }
    if (f.type === 'signature') {
      const hid = h('input', { type: 'hidden' });
      inputs[f.key] = hid;
      return h('div', { className: 'field wide' }, h('span', { textContent: f.label }), hid, ...signaturePad(hid));
    }
    const input = f.type === 'select'
      ? h('select', {}, ...f.options.map((o) => h('option', { value: o, textContent: f.labels?.[o] ?? o })))
      : h('input', { type: f.type, placeholder: f.placeholder || '', step: 'any', autocomplete: f.type === 'password' ? 'off' : '' });
    input.value = f.value;
    inputs[f.key] = input;
    return h('label', { className: ['text', 'select', 'password'].includes(f.type) ? 'field wide' : 'field' }, h('span', { textContent: f.label }), input);
  });
  const optCard = h('section', { className: 'card', hidden: !fieldEls.length }, h('h2', { textContent: 'Opsi' }), h('div', { className: 'fields' }, ...fieldEls));

  // Hasil: nama dan folder
  const nameIn = h('input', { type: 'text', maxLength: 120, id: 'outname' });
  nameIn.oninput = () => { nameDirty = true; };
  const dirText = h('div', { className: 'path grow' });
  const dirBtn = h('button', { className: 'btn', type: 'button', textContent: 'Ubah…' });
  const nameHint = h('div', { className: 'muted', textContent: tool.multiOut ? `Hasil: nama_1.${tool.ext || 'pdf'}, nama_2.${tool.ext || 'pdf'}, … (satu file per ${tool.multiOut})` : '' });
  const outCard = h('section', { className: 'card' },
    h('h2', { textContent: 'Hasil' }),
    h('label', { className: 'field' }, h('span', { textContent: 'Nama file hasil' }),
      h('div', { className: 'row' }, h('div', { className: 'grow' }, nameIn), h('span', { className: 'suffix', textContent: `.${tool.ext || 'pdf'}` }))),
    nameHint,
    h('div', { className: 'row mt' }, h('span', { className: 'muted', textContent: 'Simpan di' }), dirText, dirBtn));
  const go = h('button', { className: 'go', type: 'button', textContent: tool.action, disabled: true });
  const needHint = h('span', { className: 'muted' });
  // LibreOffice: path dipilih pengguna (auto-detect di lokasi standar)
  const loText = h('div', { className: 'path grow' });
  const loBtn = h('button', { className: 'btn', type: 'button', textContent: 'Ubah…' });
  const loCard = h('section', { className: 'card', hidden: !tool.needsOffice }, h('h2', { textContent: 'LibreOffice' }), h('div', { className: 'row' }, loText, loBtn));
  const loSync = () => {
    loText.textContent = soffice || 'Belum ditemukan. Pilih soffice.exe (folder program LibreOffice)';
    loText.title = loText.textContent;
    go.disabled = !canGo();
  };
  if (tool.needsOffice) {
    api.office().then((p) => { soffice = p; loSync(); });
    loBtn.onclick = async () => {
      const r = await api.pickOffice();
      if (r?.error) { setMsg('err', r.error); return; }
      soffice = r; loSync();
    };
  }
  const rest = h('div', { className: 'rest', hidden: true }, loCard, optCard, outCard, h('div', { className: 'row' }, go, needHint), msg);
  const cmpBox = h('div', { className: 'cmp' }); // hasil Compare
  const body = h('div', { className: 'body' }, filesBox, rest, cmpBox);
  if (tool.view) outCard.hidden = true; // tool tampilan tidak menghasilkan file

  const setMsg = (k, ...kids) => {
    msg.replaceChildren();
    if (!k) return;
    msg.className = `msg ${k}`;
    msg.append(...kids);
  };

  /* --- pratinjau langsung (tool berbasis halaman) --- */

  const pagesInput = inputs.pages || inputs.order || inputs.ranges;
  const hintEl = h('div', { className: 'hint' });
  if (kind && pagesInput) pagesInput.closest('label').append(hintEl);

  // Editor Edit PDF: bilah alat, pointer, textarea teks, undo. Dipakai viewer lewat overlay.editor.
  const hist = [];
  let edTool = 'select', edColor = '#e5483a', edSize = 18, edWidth = 3, pendingImg = null, drag = null;
  const snap = () => { hist.push(JSON.stringify(items)); if (hist.length > 60) hist.shift(); };
  function itemsChanged() {
    const out = {};
    for (const [k, l] of Object.entries(items)) {
      if (l.length) out[k] = l.map(({ img, orig, ...it }) => (it.t === 'img' ? { ...it, data: imgData[img] } : it));
    }
    inputs.items.value = JSON.stringify(out);
    const pg = Object.keys(out).length;
    boxInfo.textContent = editCount() ? `${editCount()} item di ${pg} halaman` : 'Belum ada perubahan';
    entries.forEach(paintEntry);
    go.disabled = !canGo();
  }
  const cur = () => (sel ? items[sel.n]?.[sel.i] : null);
  const resizable = (it) => it && (it.t === 'rect' || it.t === 'hl' || it.t === 'img');
  const hitAt = (n, p, pt) => {
    const l = items[n] || [];
    for (let i = l.length - 1; i >= 0; i--) {
      const b = bbOf(l[i], pt), m = 0.008;
      if (p[0] >= b[0] - m && p[0] <= b[2] + m && p[1] >= b[1] - m && p[1] <= b[3] + m) return i;
    }
    return -1;
  };

  const toolBtns = {};
  const mkTool = (id, label, title) => (toolBtns[id] = h('button', { className: 'btn', type: 'button', textContent: label, title, onclick: () => setTool(id) }));
  const colorIn = h('input', { type: 'color', value: edColor, title: 'Warna' });
  const sizeSel = h('select', { title: 'Ukuran huruf (pt)' }, ...[10, 12, 14, 18, 24, 36, 48, 72].map((s) => h('option', { value: String(s), textContent: `${s} pt` })));
  const widthSel = h('select', { title: 'Tebal garis (pt)' }, ...[1, 2, 3, 5, 8, 12].map((s) => h('option', { value: String(s), textContent: `Garis ${s}` })));
  const boldBtn = h('button', { className: 'btn', type: 'button', textContent: 'B', title: 'Tebal', onclick: () => { const it = cur(); if (it?.t === 'text') { snap(); it.bold = !it.bold; itemsChanged(); vPaint(); syncTools(); } } });
  let edFont = 'sans';
  const fontSel = h('select', { title: 'Jenis font' }, ...[['sans', 'Sans'], ['serif', 'Serif'], ['mono', 'Mono']].map(([v, l]) => h('option', { value: v, textContent: l })));
  const italicBtn = h('button', { className: 'btn', type: 'button', textContent: 'I', title: 'Miring', onclick: () => { const it = cur(); if (it?.t === 'text') { snap(); it.italic = !it.italic; itemsChanged(); vPaint(); syncTools(); } } });
  const undoBtn = h('button', { className: 'btn', type: 'button', textContent: 'Urungkan', title: 'Ctrl+Z', onclick: () => undo() });
  const delBtn = h('button', { className: 'btn', type: 'button', textContent: 'Hapus', title: 'Delete', onclick: () => removeSel() });
  sizeSel.value = String(edSize); widthSel.value = String(edWidth);
  const toolbar = h('div', { className: 'vtools' }, mkTool('select', 'Pilih', 'Pilih, geser, ubah ukuran'), mkTool('text', 'Teks', 'Klik halaman lalu ketik'), mkTool('retext', 'Edit teks', 'Klik teks asli di halaman untuk menggantinya'), mkTool('hl', 'Sorot', 'Seret untuk menyorot'),
    mkTool('rect', 'Kotak', 'Seret untuk membuat kotak'), mkTool('draw', 'Coret', 'Gambar bebas'), mkTool('img', 'Gambar', 'Pilih gambar lalu seret/klik di halaman'),
    colorIn, sizeSel, fontSel, widthSel, boldBtn, italicBtn, undoBtn, delBtn);

  function syncTools() {
    const it = cur(), t = it ? it.t : edTool;
    Object.entries(toolBtns).forEach(([id, b]) => b.classList.toggle('on', id === edTool));
    if (it) { colorIn.value = it.color || edColor; if (it.t === 'text') { if (![...sizeSel.options].some((o) => o.value === String(it.size))) sizeSel.add(new Option(`${it.size} pt`, String(it.size))); sizeSel.value = String(it.size); } if (it.width) widthSel.value = String(it.width); }
    sizeSel.hidden = !['text', 'retext'].includes(t);
    boldBtn.hidden = !['text', 'retext'].includes(t);
    fontSel.hidden = italicBtn.hidden = boldBtn.hidden;
    fontSel.value = it?.t === 'text' ? it.font || 'sans' : edFont;
    widthSel.hidden = !['rect', 'draw'].includes(t);
    colorIn.hidden = t === 'select' && !it || t === 'img';
    boldBtn.classList.toggle('on', Boolean(it?.bold));
    italicBtn.classList.toggle('on', Boolean(it?.italic));
    delBtn.disabled = !it;
    undoBtn.disabled = !hist.length;
  }
  function setTool(id) {
    closeText(true);
    if (id === 'img') { pickImage(); return; }
    edTool = id; if (id !== 'select') sel = null;
    if (id === 'retext' && vInfo) runsFor(vInfo.n).then(() => vPaint());
    syncTools(); vPaint();
  }
  async function pickImage() {
    const paths = await api.pick('image', false);
    if (!paths[0]) return;
    const bytes = await api.read(paths[0]);
    const data = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(new Blob([bytes], { type: /png$/i.test(paths[0]) ? 'image/png' : 'image/jpeg' })); });
    if (data.length > 12_000_000) { boxInfo.textContent = 'Gambar terlalu besar (maksimal sekitar 8 MB)'; return; }
    const el = new Image();
    el.src = data;
    await el.decode().catch(() => {});
    if (!el.naturalWidth) { boxInfo.textContent = 'Gambar tidak bisa dibaca'; return; }
    imgData.push(data); imgEls.push(el);
    pendingImg = { id: imgEls.length - 1, ratio: el.naturalHeight / el.naturalWidth };
    edTool = 'img'; sel = null;
    syncTools(); vPaint();
  }
  function undo() {
    closeText(false);
    if (!hist.length) return;
    items = JSON.parse(hist.pop());
    sel = null;
    itemsChanged(); vPaint(); syncTools();
  }
  function removeSel() {
    const it = cur();
    if (!it) return;
    snap(); items[sel.n].splice(sel.i, 1); sel = null;
    itemsChanged(); vPaint(); syncTools();
  }
  const recolor = (fn) => { const it = cur(); if (it) { snap(); fn(it); itemsChanged(); vPaint(); } };
  colorIn.oninput = () => { edColor = colorIn.value; recolor((it) => { it.color = edColor; }); };
  fontSel.onchange = () => { edFont = fontSel.value; recolor((it) => { if (it.t === 'text') it.font = edFont; }); };
  sizeSel.onchange = () => { edSize = Number(sizeSel.value); recolor((it) => { if (it.t === 'text') it.size = edSize; }); };
  widthSel.onchange = () => { edWidth = Number(widthSel.value); recolor((it) => { if (it.width) it.width = edWidth; }); };

  // Teks: textarea di atas halaman. Item baru baru masuk daftar kalau isinya tidak kosong.
  function openText(it, isNew, n, info) {
    closeText(true);
    const ta = h('textarea', { className: 'vtext', rows: 1, spellcheck: false, value: it.text });
    const k = info.w / info.pt.w;
    Object.assign(ta.style, { left: `${it.x * info.w}px`, top: `${it.y * info.h}px`, fontSize: `${it.size * k}px`, color: it.color, fontWeight: it.bold ? '700' : '400', fontFamily: FAM[it.font || 'sans'], fontStyle: it.italic ? 'italic' : 'normal', background: it.cover ? it.cover.color : '' });
    const fit = () => { ta.style.height = '0'; ta.style.height = `${ta.scrollHeight}px`; ta.style.width = '0'; ta.style.width = `${Math.max(ta.scrollWidth + 6, 48)}px`; };
    ta.oninput = fit;
    ta.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); closeText(false); }
      else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); closeText(true); }
    };
    ta.onblur = () => closeText(true);
    vWrap.append(ta);
    editing = { it, isNew, n, ta };
    fit(); ta.focus();
    vPaint();
  }
  function closeText(commit) {
    if (!editing) return;
    const { it, isNew, n, ta } = editing, val = ta.value;
    editing = null;
    ta.onblur = null;
    ta.remove();
    if (commit && it.cover && isNew && val === it.orig) { /* tidak berubah: tidak perlu menutup teks asli */ } else if (commit && (val.trim() || it.cover)) {
      snap(); it.text = val;
      if (isNew) (items[n] ||= []).push(it);
      sel = { n, i: items[n].indexOf(it) };
    } else if (commit && !isNew) {
      snap(); items[n].splice(items[n].indexOf(it), 1); sel = null;
    }
    itemsChanged(); vPaint(); syncTools();
  }

  // Edit teks asli: potongan teks dibaca dari halaman lewat pdf.js (hanya teks mendatar yang bisa dipilih).
  async function runsFor(n) {
    if (!runsCache.has(n)) {
      const page = await vs.doc.getPage(n), vp = page.getViewport({ scale: 1, rotation: page.rotate }), out = [];
      const tc = await page.getTextContent();
      for (const t of tc.items) {
        if (!t.str || !t.str.trim()) continue;
        const m = pdfjs.Util.transform(vp.transform, t.transform), size = Math.hypot(m[2], m[3]);
        if (Math.abs(m[1]) > 0.01 * Math.abs(m[0]) || size < 3) continue;
        let bold = false, italic = false, nm = '';
        try { const o = page.commonObjs.get(t.fontName); nm = o.name || ''; bold = /bold|black|heavy/i.test(nm) || Boolean(o.bold); italic = /italic|oblique/i.test(nm) || Boolean(o.italic); } catch {}
        const fam = tc.styles[t.fontName]?.fontFamily || '';
        const font = /monospace/i.test(fam) || /courier|consolas|mono/i.test(nm) ? 'mono' : /(^|,\s*)serif\s*$/i.test(fam) || (/times|georgia|garamond|palatino|cambria|serif/i.test(nm) && !/sans/i.test(nm)) ? 'serif' : 'sans';
        const cx = Math.max(0, m[4] - 1), cy = Math.max(0, m[5] - size * 0.95);
        out.push({ text: t.str.trimEnd(), size: Math.round(size * 10) / 10, bold, italic, font, x: m[4] / vp.width, y: (m[5] - 0.8 * size) / vp.height,
          cover: { x: cx / vp.width, y: cy / vp.height, w: Math.min(t.width + 2, vp.width - cx) / vp.width, h: (size * 1.25) / vp.height } });
      }
      runsCache.set(n, out);
    }
    return runsCache.get(n);
  }
  // Warna latar = warna paling banyak di kotak teks; warna teks = piksel yang paling jauh dari latar.
  function sampleColors(c) {
    const W = vCanvas.width, H = vCanvas.height, x = Math.min(W - 1, Math.floor(c.x * W)), y = Math.min(H - 1, Math.floor(c.y * H));
    const d = vCanvas.getContext('2d').getImageData(x, y, Math.max(1, Math.min(Math.floor(c.w * W), W - x)), Math.max(1, Math.min(Math.floor(c.h * H), H - y))).data;
    const cnt = new Map();
    for (let i = 0; i < d.length; i += 4) {
      const k = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3), e = cnt.get(k);
      if (e) e.n++; else cnt.set(k, { n: 1, c: [d[i], d[i + 1], d[i + 2]] });
    }
    const bg = [...cnt.values()].sort((a, b) => b.n - a.n)[0].c;
    let fg = [0, 0, 0], far = 60 * 60;
    for (let i = 0; i < d.length; i += 4) {
      const dist = (d[i] - bg[0]) ** 2 + (d[i + 1] - bg[1]) ** 2 + (d[i + 2] - bg[2]) ** 2;
      if (dist > far) { far = dist; fg = [d[i], d[i + 1], d[i + 2]]; }
    }
    const hex = (v) => '#' + v.map((q) => q.toString(16).padStart(2, '0')).join('');
    return { bg: hex(bg), fg: hex(fg) };
  }
  async function retext(p, n, info) {
    const i = hitAt(n, p, info.pt);
    if (i >= 0 && items[n][i].t === 'text' && items[n][i].cover) { openText(items[n][i], false, n, info); return; }
    const r = (await runsFor(n)).find((q) => p[0] >= q.cover.x && p[0] <= q.cover.x + q.cover.w && p[1] >= q.cover.y && p[1] <= q.cover.y + q.cover.h);
    if (!r || vInfo?.n !== n) return;
    const col = sampleColors(r.cover);
    openText({ t: 'text', x: r.x, y: r.y, text: r.text, orig: r.text, size: r.size, color: col.fg, bold: r.bold, italic: r.italic, font: r.font, cover: { ...r.cover, color: col.bg } }, true, n, info);
  }

  const editor = {
    toolbar,
    flush: () => closeText(true),
    page: (n) => { if (edTool === 'retext') runsFor(n).then(() => vPaint()); },
    close: () => { closeText(true); sel = null; itemsChanged(); },
    down(p, e, info) {
      const n = info.n, c = cur();
      closeText(true);
      if (edTool === 'select') {
        const hs = resizable(c) && sel.n === n && (() => { const b = bbOf(c, info.pt); return Math.abs(p[0] - b[2]) < 12 / info.w && Math.abs(p[1] - b[3]) < 12 / info.h; })();
        if (hs) { drag = { mode: 'resize', start: p, orig: { ...c }, snapped: false }; return true; }
        const i = hitAt(n, p, info.pt);
        sel = i >= 0 ? { n, i } : null;
        syncTools(); vPaint();
        if (i < 0) return false;
        drag = { mode: 'move', start: p, orig: JSON.parse(JSON.stringify(items[n][i])), snapped: false };
        return true;
      }
      if (edTool === 'text') { drag = { mode: 'text', p, n }; return true; }
      if (edTool === 'retext') { drag = { mode: 'retext', p, n }; return true; }
      if (edTool === 'img' && !pendingImg) return false;
      snap();
      const it = edTool === 'draw' ? { t: 'draw', pts: [p], color: edColor, width: edWidth }
        : edTool === 'img' ? { t: 'img', img: pendingImg.id, x: p[0], y: p[1], w: 0, h: 0 }
        : { t: edTool, x: p[0], y: p[1], w: 0, h: 0, color: edColor, width: edWidth, fill: false };
      (items[n] ||= []).push(it);
      drag = { mode: 'new', it, start: p, n };
      return true;
    },
    move(p, e, info) {
      if (!drag) return;
      const d = [p[0] - drag.start[0], p[1] - drag.start[1]];
      if (drag.mode === 'new') {
        const it = drag.it;
        if (it.t === 'draw') { const l = it.pts[it.pts.length - 1]; if (Math.hypot((p[0] - l[0]) * info.w, (p[1] - l[1]) * info.h) > 2) it.pts.push(p); }
        else if (it.t === 'img') { it.w = Math.abs(d[0]); it.h = it.w * pendingImg.ratio * (info.pt.w / info.pt.h); it.x = d[0] < 0 ? drag.start[0] - it.w : drag.start[0]; }
        else { it.x = Math.min(p[0], drag.start[0]); it.y = Math.min(p[1], drag.start[1]); it.w = Math.abs(d[0]); it.h = Math.abs(d[1]); }
      } else if (drag.mode === 'move') {
        if (!drag.snapped && Math.hypot(d[0] * info.w, d[1] * info.h) > 3) { drag.snapped = true; hist.push(JSON.stringify({ ...items, [sel.n]: items[sel.n].map((x, i) => (i === sel.i ? drag.orig : x)) })); }
        if (!drag.snapped) return;
        const it = items[sel.n][sel.i], o = drag.orig;
        if (it.t === 'draw') it.pts = o.pts.map((q) => [q[0] + d[0], q[1] + d[1]]);
        else { it.x = o.x + d[0]; it.y = o.y + d[1]; }
      } else if (drag.mode === 'resize') {
        if (!drag.snapped) { drag.snapped = true; hist.push(JSON.stringify({ ...items, [sel.n]: items[sel.n].map((x, i) => (i === sel.i ? drag.orig : x)) })); }
        const it = cur(), o = drag.orig;
        it.w = Math.max(0.01, o.w + d[0]);
        it.h = it.t === 'img' ? it.w * (o.h / o.w) : Math.max(0.01, o.h + d[1]);
      } else return;
      vPaint();
    },
    up(p, e, info) {
      const d0 = drag; drag = null;
      if (!d0) return;
      if (d0.mode === 'retext') { retext(d0.p, d0.n, info); return; }
      if (d0.mode === 'text') {
        openText({ t: 'text', x: d0.p[0], y: d0.p[1], text: '', size: edSize, color: edColor, bold: false, font: edFont }, true, d0.n, info);
        return;
      }
      if (d0.mode === 'new') {
        const it = d0.it, l = items[d0.n];
        if (it.t === 'draw' && it.pts.length === 1) it.pts.push([it.pts[0][0] + 0.0005, it.pts[0][1]]); // titik
        if (it.t === 'img' && it.w < 0.01) { it.w = 0.25; it.h = 0.25 * pendingImg.ratio * (info.pt.w / info.pt.h); }
        else if ((it.t === 'rect' || it.t === 'hl') && it.w < 0.005 && it.h < 0.005) { l.pop(); hist.pop(); vPaint(); syncTools(); return; }
        if (it.t === 'img') { edTool = 'select'; pendingImg = null; }
        sel = it.t === 'draw' ? null : { n: d0.n, i: l.indexOf(it) };
      }
      itemsChanged(); vPaint(); syncTools();
    },
    dbl(p, info) {
      if (edTool !== 'select') return;
      const i = hitAt(info.n, p, info.pt);
      if (i >= 0 && items[info.n][i].t === 'text') openText(items[info.n][i], false, info.n, info);
    },
    key(e) {
      if (editing) return false;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { undo(); return true; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel) { removeSel(); return true; }
      if (e.key === 'Escape' && sel) { sel = null; syncTools(); vPaint(); return true; }
      return false;
    },
  };

  function boxesChanged() {
    inputs.boxes.value = JSON.stringify(boxes);
    const pg = Object.values(boxes).filter((l) => l.length).length;
    boxInfo.textContent = boxCount() ? `${boxCount()} area di ${pg} halaman akan dihitamkan` : 'Belum ada area';
    entries.forEach(paintEntry);
    go.disabled = !canGo();
  }

  const canGo = () => files.length >= (tool.min || 1) && !st.bad && !(tool.required && !v(tool.required).trim()) && !(tool.needsOffice && !soffice) && !(kind === 'redact' && !boxCount()) && !(kind === 'edit' && !editCount());
  const want = (n) => (kind === 'rotate' && (!st.on || st.on.has(n)) ? Number(v('angle')) || 0 : 0); // putaran tambahan halaman n

  // Hitung ulang status tiap halaman dari isi kolom: halaman terpilih, label, urutan, warna.
  async function update() {
    const s = blank();
    const pg = (spec) => api.pages(spec, numPages);
    if (kind === 'organize') {
      const spec = v('order'), r = await pg(spec);
      if (!spec.trim()) s.hint = 'Isi urutan halaman, mis. 3,1,2';
      else if (!r.ok) { s.bad = true; s.hint = r.error; }
      else {
        const pos = {}; // halaman asli -> posisi baru
        r.idx.forEach((i, p) => { (pos[i + 1] ||= []).push(p + 1); });
        s.on = new Set(Object.keys(pos).map(Number));
        for (let n = 1; n <= numPages; n++) {
          s.label[n] = pos[n] ? `${n} → ${pos[n].join(', ')}` : `${n} · dihapus`;
          s.order[n] = pos[n] ? pos[n][0] : 1000 + n;
        }
        s.hint = `Hasil ${r.idx.length} halaman, ${numPages - s.on.size} dihapus`;
      }
    } else if (kind === 'split') {
      const spec = v('ranges');
      const parts = spec.trim() ? spec.split(',') : [...Array(numPages).keys()];
      const groups = {}; // halaman -> nomor file hasil
      for (const [g, part] of parts.entries()) {
        // Kosong = satu file per halaman: tidak perlu tanya validasi 500+ kali.
        const r = spec.trim() ? await pg(part) : { ok: true, idx: [part] };
        if (!r.ok) { s.bad = true; s.hint = r.error; break; }
        r.idx.forEach((i) => { (groups[i + 1] ||= []).push(g + 1); });
      }
      if (s.bad) s.on = new Set();
      else {
        s.on = new Set(Object.keys(groups).map(Number));
        for (let n = 1; n <= numPages; n++) {
          s.label[n] = groups[n] ? `${n} · File ${groups[n].join(', ')}` : `${n} · dilewati`;
          if (groups[n]) s.color[n] = groupColor(groups[n][0]);
        }
        s.hint = `Menghasilkan ${parts.length} file${spec.trim() ? '' : ' (satu per halaman)'}`;
      }
    } else if (kind) {
      const spec = v('pages'), r = await pg(spec);
      if (!r.ok) { s.bad = true; s.hint = r.error; s.on = new Set(); }
      else {
        s.on = new Set(r.idx.map((i) => i + 1));
        if (spec.trim()) s.hint = `${r.idx.length} dari ${numPages} halaman akan diproses`;
      }
    }
    st = s;
    hintEl.textContent = s.hint;
    hintEl.className = s.bad ? 'hint bad' : 'hint';
  }

  function paintOverlay(cv, w, hh, pt, n, big) {
    const on = !st.on || st.on.has(n);
    if (kind === 'watermark') drawWatermark(cv, w, hh, pt, on ? v('text') : '', Number(v('size')), Number(v('opacity')));
    else if (kind === 'pagenumbers') drawNumber(cv, w, hh, pt, on ? v('fmt').replaceAll('{n}', n).replaceAll('{total}', numPages) : '', v('pos'));
    else if (kind === 'redact') drawRedact(cv, w, hh, pt, boxes[n]);
    else if (kind === 'edit') drawEdit(cv, w, hh, pt, items[n], big && sel?.n === n ? sel.i : -1, editing?.it, imgEls, big && edTool === 'retext' ? runsCache.get(n) : null);
    else if (kind === 'sign') drawSignature(cv, w, hh, pt, on ? sigImg : null, v('pos'), Number(v('size')));
    else if (kind === 'crop') drawCrop(cv, w, hh, pt, on ? ['top', 'right', 'bottom', 'left'].map((k) => Number(v(k))) : null);
    else cv.width = 0;
  }

  async function renderEntry(e) {
    e.rot = want(e.n);
    const s = await drawPage(e.doc, e.n, e.canvas, 300, Infinity, e.rot);
    e.ph.style.aspectRatio = `${s.w} / ${s.h}`;
    e.ph.classList.remove('loading');
    e.pt = s.pt;
    paintEntry(e);
  }

  function paintEntry(e) {
    const on = !st.on || st.on.has(e.n);
    e.pg.classList.toggle('off', !on);
    e.pg.style.order = String(st.order[e.n] ?? e.n);
    e.label.textContent = st.label[e.n] ?? String(e.n);
    e.ph.style.borderColor = st.color[e.n] || '';
    e.ph.style.borderWidth = st.color[e.n] ? '3px' : '';
    if (!e.pt) return; // belum dirender
    if (HAS_OVERLAY.has(kind)) paintOverlay(e.cv, e.ph.clientWidth, e.ph.clientHeight, e.pt, e.n);
    if (e.rot !== want(e.n)) restale(e.job);
  }

  async function refresh() {
    if (!numPages) return;
    await update();
    entries.forEach(paintEntry);
    go.disabled = !canGo();
  }

  if (kind) {
    overlay = {
      rotation: want,
      paint: (cv, w, hh, pt, n, big) => paintOverlay(cv, w, hh, pt, n, big),
      editor: kind === 'edit' ? editor : null,
      edit: kind === 'redact' ? {
        get: (n) => boxes[n] || [],
        add: (n, b) => { (boxes[n] ||= []).push(b); boxesChanged(); },
        remove: (n, i) => { boxes[n].splice(i, 1); boxesChanged(); },
      } : null,
    };
    const schedule = () => { clearTimeout(timer); timer = setTimeout(refresh, 150); };
    Object.values(inputs).forEach((el) => el.addEventListener('input', schedule));
    if (kind === 'sign') {
      inputs.signature.addEventListener('input', () => {
        sigImg = null;
        if (!inputs.signature.value) return;
        const i = new Image();
        i.onload = () => { sigImg = i; schedule(); };
        i.src = inputs.signature.value;
      });
    }
  } else {
    Object.values(inputs).forEach((el) => el.addEventListener('input', () => { go.disabled = !canGo(); }));
  }

  /* --- gambar daftar file / grid halaman --- */

  const removeAt = (i) => { files.splice(i, 1); draw(); };
  const move = (i, d) => { [files[i], files[i + d]] = [files[i + d], files[i]]; draw(); };

  function thumbFor(path) {
    const btn = h('button', { className: 'cthumb', type: 'button', title: 'Lihat' });
    if (!isPdf(path) && !/\.(jpe?g|png)$/i.test(path)) { // dokumen Office: tanpa gambar, cukup label tipe
      btn.append(h('span', { className: 'ext', textContent: path.split('.').pop().slice(0, 5) }));
      btn.style.cursor = 'default';
      return { btn, info: h('div', { className: 'muted', textContent: 'Dokumen Office' }) };
    }
    if (!isPdf(path)) {
      const img = h('img', { alt: '' });
      btn.append(img);
      api.read(path).then((b) => {
        const u = URL.createObjectURL(new Blob([b], { type: /png$/i.test(path) ? 'image/png' : 'image/jpeg' }));
        blobUrls.push(u);
        img.src = u;
      }).catch(() => {});
      btn.style.cursor = 'default';
      return { btn, info: null };
    }
    const info = h('div', { className: 'muted' }, spinner(), 'Membaca…');
    const canvas = h('canvas');
    btn.append(canvas);
    btn.onclick = () => openViewer(path);
    loadDoc(path).then((doc) => {
      info.textContent = doc ? `${doc.numPages} halaman` : locked.has(path) ? 'PDF terkunci password' : 'Tidak bisa dipratinjau (rusak?)';
    });
    lazy(btn, async () => {
      const doc = await loadDoc(path);
      if (doc) await drawPage(doc, 1, canvas, 56, 72);
    });
    return { btn, info };
  }

  // Tampilan daftar (Merge, JPG to PDF): urutan file penting.
  function drawMulti() {
    const list = h('section', { className: 'card list' });
    filesBox.append(list);
    files.forEach((path, i) => {
      const { btn, info } = thumbFor(path);
      list.append(h('div', { className: 'fcard' },
        h('span', { className: 'num', textContent: String(i + 1) }),
        btn,
        h('div', { className: 'grow' }, h('div', { className: 'cname', textContent: fileName(path), title: path }), info || ''),
        h('button', { className: 'btn icon', type: 'button', textContent: '↑', title: 'Naik', 'aria-label': 'Naik', disabled: i === 0, onclick: () => move(i, -1) }),
        h('button', { className: 'btn icon', type: 'button', textContent: '↓', title: 'Turun', 'aria-label': 'Turun', disabled: i === files.length - 1, onclick: () => move(i, 1) }),
        h('button', { className: 'btn icon', type: 'button', textContent: '✕', title: 'Hapus', 'aria-label': 'Hapus', onclick: () => removeAt(i) })));
    });
    addBtn.hidden = files.length >= (tool.max || Infinity);
    list.append(addBtn);
  }

  // Tampilan grid halaman (tool lain): opsi di kiri, hasil nyata terlihat di thumbnail.
  function drawSingle() {
    const path = files[0];
    const info = h('div', { className: 'muted' }, spinner(), 'Membaca file…');
    const grid = h('div', { className: 'grid' });
    if (!isPdf(path)) info.textContent = 'Dokumen Office: tidak ada pratinjau, hasilnya PDF setelah dikonversi';
    // Bar file: nama di kiri, tombol selalu di tepi kanan.
    filesBox.append(
      h('div', { className: 'filebar' },
        h('div', { className: 'grow' }, h('div', { className: 'cname', textContent: fileName(path), title: path }), info),
        h('button', { className: 'btn', type: 'button', textContent: 'Ganti file', onclick: pick }),
        h('button', { className: 'btn danger', type: 'button', textContent: 'Hapus', title: 'Hapus file dari daftar', onclick: () => removeAt(0) })),
      grid);
    if (!isPdf(path)) { go.disabled = !canGo(); return; }
    grid.append(h('div', { className: 'loadbox' }, spinner(), 'Membaca dan menyiapkan pratinjau. File besar butuh beberapa saat…'));
    const t = token;
    loadDoc(path).then(async (doc) => {
      if (t !== token || files[0] !== path) return;
      grid.replaceChildren();
      if (!doc && locked.has(path)) {
        info.textContent = 'PDF terkunci password';
        // Pratinjau saja: password hanya dipakai di layar ini dan tidak dikirim ke proses.
        const pw = h('input', { type: 'password', placeholder: 'Password PDF', autocomplete: 'off' }), err = h('div', { className: 'hint bad' });
        const openBtn = h('button', { className: 'btn', type: 'button', textContent: 'Buka pratinjau' });
        const tryOpen = async () => {
          openBtn.disabled = true;
          const d = await loadDoc(path, pw.value);
          if (t !== token || files[0] !== path) return;
          if (d) draw(); else { err.textContent = 'Password salah'; openBtn.disabled = false; }
        };
        openBtn.onclick = tryOpen;
        pw.onkeydown = (e) => { if (e.key === 'Enter') tryOpen(); };
        grid.append(h('section', { className: 'card loadbox lock' },
          h('p', { textContent: tool.id === 'unlock' ? 'PDF ini terkunci. Isi password di kolom opsi, lalu klik tombol aksi.' : 'PDF ini terkunci password. Masukkan password untuk melihat pratinjau. Untuk memprosesnya, buka kunci dulu dengan Unlock PDF.' }),
          tool.id === 'unlock' ? '' : h('div', { className: 'row' }, h('div', { className: 'grow' }, pw), openBtn), err));
        return;
      }
      if (!doc) { info.textContent = 'Tidak bisa dipratinjau (file rusak?). Proses tetap bisa dicoba.'; return; }
      info.textContent = `${doc.numPages} halaman · klik untuk memperbesar`;
      numPages = doc.numPages;
      if (kind) await update();
      if (t !== token || files[0] !== path) return;
      go.disabled = !canGo();
      for (let n = 1; n <= doc.numPages; n++) {
        const canvas = h('canvas');
        const cv = h('canvas', { className: 'over' });
        const ph = h('div', { className: 'ph loading' }, canvas, ...(HAS_OVERLAY.has(kind) ? [cv] : []));
        const label = h('span', { textContent: String(n) });
        const pg = h('button', { className: 'pg', type: 'button', onclick: () => openViewer(path, n) }, ph, label);
        const e = { pg, ph, canvas, cv, label, n, doc, pt: null, rot: 0 };
        entries.push(e);
        grid.append(pg);
        paintEntry(e);
        e.job = lazy(ph, () => renderEntry(e));
      }
    });
  }

  function draw() {
    resetJobs(); // semua elemen thumbnail lama dibuang
    cmpRun++; cmpBox.replaceChildren();
    filesBox.replaceChildren();
    setMsg(null);
    entries = []; numPages = 0; st = blank(); hintEl.textContent = '';
    if (inputs.boxes) { boxes = {}; boxesChanged(); }
    if (inputs.items) { closeText(false); items = {}; runsCache.clear(); sel = null; hist.length = 0; imgEls.length = 0; imgData.length = 0; pendingImg = null; edTool = 'select'; syncTools(); itemsChanged(); }
    if (files.length) (tool.multi ? drawMulti : drawSingle)();
    drop.hidden = files.length > 0;
    rest.hidden = !files.length;
    const two = !tool.multi && files.length > 0; // opsi di kiri, grid halaman di kanan
    body.classList.toggle('two', two);
    $('main').classList.toggle('two', two);
    const min = tool.min || 1;
    go.disabled = !canGo();
    needHint.textContent = files.length < min ? `Pilih minimal ${min} file` : '';
    if (!nameDirty) nameIn.value = files.length ? stem(fileName(files[0])) + (tool.suffix || '') : '';
    syncOut();
  }

  // Folder tujuan saja: tidak perlu menggambar ulang thumbnail ratusan halaman.
  function syncOut() {
    dirText.textContent = outDir || (files.length ? dirOf(files[0]) : '');
    dirText.title = dirText.textContent;
  }

  /* --- aksi --- */

  const add = (paths) => {
    if (!paths.length) return;
    files = tool.multi ? [...files, ...paths.filter((p) => !files.includes(p))].slice(0, tool.max || Infinity) : [paths[0]];
    draw();
  };
  async function pick() { add(await api.pick(tool.accept, tool.multi)); }
  drop.onclick = pick;
  addBtn.onclick = pick;
  dirBtn.onclick = async () => { const d = await api.pickDir(); if (d) { outDir = d; syncOut(); } };

  const main = $('main');
  main.ondragover = (e) => { e.preventDefault(); main.classList.add('dragging'); };
  main.ondragleave = (e) => { if (!main.contains(e.relatedTarget)) main.classList.remove('dragging'); };
  api.onDrop(tool.accept, (r) => {
    main.classList.remove('dragging');
    if (r.length) add(r);
    else if (files.length) setMsg('err', 'Tipe file tidak sesuai untuk tool ini.');
  });

  let cmpRun = 0; // naik tiap file berubah atau dibatalkan: menghentikan perbandingan yang sedang jalan
  async function runCompare() {
    const id = ++cmpRun, [pa, pb] = files;
    let cancelled = false;
    go.disabled = true;
    go.replaceChildren(spinner(true), 'Membandingkan…');
    cmpBox.replaceChildren();
    const done = () => { go.textContent = tool.action; go.disabled = !canGo(); };
    const [dA, dB] = await Promise.all([loadDoc(pa), loadDoc(pb)]);
    if (id !== cmpRun) return;
    if (!dA || !dB) { setMsg('err', 'Salah satu file tidak bisa dibuka (terkunci atau rusak). Coba Unlock atau Repair dulu.'); done(); return; }
    const prog = h('span');
    setMsg('info', spinner(), prog, ' ', h('button', { className: 'btn', type: 'button', textContent: 'Batal', onclick: () => { cancelled = true; } }));
    const thr = THRESH[v('sens')] ?? THRESH.normal, only = v('only') === 'diff';
    const N = Math.max(dA.numPages, dB.numPages), differ = [];
    let i = 1;
    for (; i <= N; i++) {
      if (id !== cmpRun) return;
      if (cancelled) break;
      prog.textContent = `Membandingkan halaman ${i} dari ${N}…`;
      const fig = (title, cv) => h('figure', { className: 'cmpfig' }, cv, h('figcaption', { textContent: title }));
      const row = (label, cls, ...figs) => cmpBox.append(h('section', { className: 'card' },
        h('div', { className: 'cmphead' }, h('strong', { textContent: `Halaman ${i}` }), h('span', { className: `badge ${cls}`, textContent: label })),
        h('div', { className: 'cmpgrid' }, ...figs)));
      if (i > dA.numPages || i > dB.numPages) {
        const onlyA = i <= dA.numPages, cv = h('canvas');
        await drawPage(onlyA ? dA : dB, i, cv, 420);
        differ.push(i);
        row(`Hanya ada di file ${onlyA ? 1 : 2}`, 'bad', fig(onlyA ? 'Lama' : 'Baru', cv));
      } else {
        const cA = h('canvas'), cB = h('canvas');
        const sA = await drawPage(dA, i, cA, 420), sB = await drawPage(dB, i, cB, 420);
        const sizeDiff = Math.abs(sA.pt.w / sA.pt.h - sB.pt.w / sB.pt.h) > 0.01;
        const r = diffPages(cA, cB, thr);
        const bad = sizeDiff || r.n >= 20;
        if (bad) differ.push(i);
        if (bad || !only) {
          row(sizeDiff ? 'Ukuran halaman berbeda' : bad ? `Berbeda (${Math.max(r.pct, 0.01).toFixed(2)}% area)` : 'Sama', bad ? 'bad' : 'ok',
            fig('Lama', cA), fig('Baru', cB), fig('Perbedaan', r.diff));
        }
      }
      await new Promise((res) => setTimeout(res)); // beri kesempatan UI bergerak
    }
    if (id !== cmpRun) return;
    const list = differ.length > 12 ? `${differ.slice(0, 12).join(", ")}, …` : differ.join(', ');
    const scope = cancelled ? `Dibatalkan di halaman ${i}. Sejauh ini ` : '';
    if (differ.length) setMsg('info', h('strong', { textContent: `${scope}${differ.length} dari ${N} halaman berbeda` }), h('div', { textContent: `Halaman: ${list}` }));
    else setMsg('ok', h('strong', { textContent: `${scope}Tidak ada perbedaan visual di ${cancelled ? i - 1 : N} halaman yang dibandingkan` }));
    done();
  }

  go.onclick = async () => {
    if (tool.view === 'compare') { runCompare(); return; }
    go.disabled = true;
    go.replaceChildren(spinner(true), 'Memproses…');
    progEl = h('span', { textContent: 'Memproses… file besar butuh beberapa saat' });
    const stop = h('button', { className: 'btn', type: 'button', textContent: 'Batal', onclick: () => { stop.disabled = true; stop.textContent = 'Membatalkan…'; api.cancel(); } });
    setMsg('info', spinner(), progEl, ' ', stop);
    const opts = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value]));
    const r = await api.run(tool.id, files, opts, { name: tool.batch && !nameDirty ? '' : nameIn.value, dir: outDir });
    progEl = null;
    go.textContent = tool.action;
    go.disabled = !canGo();
    if (!r.ok) { setMsg(r.error === 'Dibatalkan' ? 'info' : 'err', r.error === 'Dibatalkan' ? 'Dibatalkan.' : r.error); return; }
    setMsg('ok',
      h('strong', { textContent: `✓ Selesai: ${r.saved.length} file disimpan` }),
      ...(r.note ? [h('div', { textContent: r.note })] : []),
      ...r.saved.map((p) => h('div', { className: 'path', textContent: p })),
      h('div', { className: 'row' },
        h('button', { className: 'btn', type: 'button', textContent: 'Tampilkan di folder', onclick: () => api.reveal(r.saved[0]) }),
        h('button', { className: 'btn', type: 'button', textContent: 'Mulai lagi', onclick: () => show(tool, navBtn) })));
    msg.scrollIntoView({ block: 'nearest' });
  };

  const head = h('header', { className: 'head' }, h('div', { className: 'wrap' },
    h('h1', { textContent: tool.name }), h('p', { className: 'desc', textContent: tool.desc })));
  main.replaceChildren(head, h('div', { className: 'content' }, h('div', { className: 'wrap' }, drop, body)));
  new ResizeObserver(() => main.style.setProperty('--hh', `${head.offsetHeight}px`)).observe(head);
  draw();
}

api.tools().then((tools) => {
  const nav = $('nav');
  nav.append(h('div', { className: 'brand' }, 'ZeroTrust', h('b', { textContent: 'PDF' })));
  let group = null, first = null;
  tools.forEach((t) => {
    if (t.group !== group) { group = t.group; nav.append(h('h3', { textContent: group })); }
    const b = h('button', { type: 'button', textContent: t.name });
    b.onclick = () => show(t, b);
    nav.append(b);
    first ||= b;
  });
  first.click();
});
