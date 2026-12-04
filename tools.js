// Semua logika PDF di sini: murni JS (pdf-lib), tanpa Electron, jadi bisa dites langsung.
// Tiap tool: { id, name, desc, accept, multi, fields, run(files, opts) -> [{name, bytes}] }
// files = [{name, buf}] (name tanpa path).
const { PDFDocument, StandardFonts, rgb, degrees, LineCapStyle } = require('pdf-lib');
const { qpdf } = require('./qpdf');
const { gsPdf, gsPdfa, gsJpg } = require('./gs');
const { ocrPdf } = require('./ocr');
const office = require('./office');
const runctx = require('./runctx');

const base = (n) => n.replace(/\.[^.]+$/, '');

// "1-3,5" -> [0,1,2,4]. Kosong = semua halaman. Melempar error kalau tidak valid.
function pages(spec, total) {
  if (!spec || !spec.trim()) return [...Array(total).keys()];
  const out = [];
  for (const part of spec.split(',')) {
    const m = part.trim().match(/^(\d+)(?:-(\d+))?$/);
    if (!m) throw new Error(`Rentang tidak valid: "${part.trim()}"`);
    const a = +m[1], b = m[2] ? +m[2] : a;
    if (a < 1 || a > b || b > total) throw new Error(`Halaman di luar 1-${total}: "${part.trim()}"`);
    for (let i = a; i <= b; i++) out.push(i - 1);
  }
  return out;
}

async function load(f) {
  try {
    return await PDFDocument.load(f.buf);
  } catch (e) {
    
    throw new Error(`Tidak bisa membuka "${f.name}": ${/encrypt/i.test(e.message) ? 'PDF terkunci password, buka dulu dengan Unlock' : 'file rusak atau bukan PDF'}`);
  }
}

async function subset(src, idx) {
  const d = await PDFDocument.create();
  (await d.copyPages(src, idx)).forEach((p) => d.addPage(p));
  return d.save();
}

const num = (v, name) => {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} harus angka`);
  return n;
};

// Kolom pilihan halaman yang sama untuk semua tool berbasis halaman (kosong = semua halaman).
const pagesField = (label) => ({ key: 'pages', label, type: 'text', value: '', placeholder: 'kosong = semua, mis. 1-3,5' });

// Geometri halaman seperti yang terlihat di layar (memperhitungkan CropBox dan rotasi halaman).
// map(u, v): titik tampil (pecahan 0..1 dari kiri-atas) -> koordinat mutlak di ruang halaman asli.
function pageGeom(p) {
  const cb = p.getCropBox(), R = ((Math.round(p.getRotation().angle / 90) * 90) % 360 + 360) % 360;
  const { width: cw, height: ch } = cb;
  const m = { 0: (u, v) => [u * cw, (1 - v) * ch], 90: (u, v) => [v * cw, u * ch], 180: (u, v) => [(1 - u) * cw, v * ch], 270: (u, v) => [(1 - v) * cw, (1 - u) * ch] }[R];
  return { R, cb, dispW: R % 180 ? ch : cw, dispH: R % 180 ? cw : ch, map: (u, v) => { const [x, y] = m(u, v); return [cb.x + x, cb.y + y]; } };
}

const hexColor = (c) => rgb(...[1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255));

const tools = [
  {
    id: 'merge', name: 'Merge PDF', desc: 'Gabungkan beberapa PDF sesuai urutan daftar.',
    accept: 'pdf', multi: true, fields: [],
    async run(files) {
      if (files.length < 2) throw new Error('Pilih minimal 2 PDF');
      const out = await PDFDocument.create();
      for (const f of files) {
        const src = await load(f);
        (await out.copyPages(src, src.getPageIndices())).forEach((p) => out.addPage(p));
      }
      return [{ name: 'merged.pdf', bytes: await out.save() }];
    },
  },
  {
    id: 'split', name: 'Split PDF', desc: 'Pecah PDF. Kosongkan = satu file per halaman. Contoh "1-3,4-6" = dua file.',
    accept: 'pdf', multi: false,
    fields: [{ key: 'ranges', label: 'Rentang halaman', type: 'text', value: '', placeholder: 'mis. 1-3,4-6 (kosong = per halaman)' }],
    async run([f], o) {
      const src = await load(f), n = src.getPageCount();
      const groups = o.ranges.trim() ? o.ranges.split(',') : [...Array(n).keys()].map((i) => String(i + 1));
      const out = [];
      for (const [i, g] of groups.entries()) {
        out.push({ name: `${base(f.name)}_${i + 1}.pdf`, bytes: await subset(src, pages(g, n)) });
      }
      return out;
    },
  },
  {
    id: 'organize', name: 'Organize PDF', desc: 'Susun ulang atau hapus halaman. Tulis urutan baru, mis. "3,1,2". Halaman yang tidak ditulis akan dihapus.',
    accept: 'pdf', multi: false,
    fields: [{ key: 'order', label: 'Urutan halaman', type: 'text', value: '', placeholder: 'mis. 3,1,2' }],
    async run([f], o) {
      if (!o.order.trim()) throw new Error('Isi urutan halaman');
      const src = await load(f);
      return [{ name: `${base(f.name)}_organized.pdf`, bytes: await subset(src, pages(o.order, src.getPageCount())) }];
    },
  },
  {
    id: 'rotate', name: 'Rotate PDF', desc: 'Putar halaman. Kosongkan halaman = semua.',
    accept: 'pdf', multi: false,
    fields: [
      { key: 'angle', label: 'Sudut', type: 'select', options: ['90', '180', '270'], value: '90', labels: { 90: '90° searah jarum jam', 180: '180°', 270: '90° berlawanan jarum jam' } },
      pagesField('Halaman yang diputar'),
    ],
    async run([f], o) {
      const src = await load(f), all = src.getPages();
      for (const i of pages(o.pages, all.length)) {
        all[i].setRotation(degrees((all[i].getRotation().angle + Number(o.angle)) % 360));
      }
      return [{ name: `${base(f.name)}_rotated.pdf`, bytes: await src.save() }];
    },
  },
  {
    id: 'crop', name: 'Crop PDF', desc: 'Potong margin halaman (satuan point, 72 pt = 1 inci).',
    accept: 'pdf', multi: false,
    fields: [
      ...['top', 'right', 'bottom', 'left'].map((k, i) => ({
        key: k, label: `Margin ${['atas', 'kanan', 'bawah', 'kiri'][i]} (pt)`, type: 'number', value: '0',
      })),
      pagesField('Halaman yang dipotong'),
    ],
    async run([f], o) {
      const [t, r, b, l] = ['top', 'right', 'bottom', 'left'].map((k) => num(o[k], k));
      const src = await load(f), all = src.getPages();
      for (const p of pages(o.pages, all.length).map((i) => all[i])) {
        const m = p.getMediaBox(), w = m.width - l - r, h = m.height - t - b;
        if (w <= 0 || h <= 0 || [t, r, b, l].some((v) => v < 0)) throw new Error('Margin terlalu besar atau negatif');
        p.setCropBox(m.x + l, m.y + b, w, h);
      }
      return [{ name: `${base(f.name)}_cropped.pdf`, bytes: await src.save() }];
    },
  },
  {
    id: 'watermark', name: 'Watermark', desc: 'Teks diagonal di tengah halaman. Hanya karakter Latin.',
    accept: 'pdf', multi: false,
    fields: [
      { key: 'text', label: 'Teks', type: 'text', value: 'CONFIDENTIAL' },
      { key: 'size', label: 'Ukuran font', type: 'number', value: '60' },
      { key: 'opacity', label: 'Opacity (0-1)', type: 'number', value: '0.25' },
      pagesField('Halaman yang diberi watermark'),
    ],
    async run([f], o) {
      if (!o.text.trim()) throw new Error('Isi teks watermark');
      const size = num(o.size, 'Ukuran'), opacity = num(o.opacity, 'Opacity');
      const src = await load(f), font = await src.embedFont(StandardFonts.HelveticaBold);
      const w = (() => {
        try { return font.widthOfTextAtSize(o.text, size); } catch { throw new Error('Teks memuat karakter non-Latin yang belum didukung'); }
      })();
      const c = Math.SQRT1_2, h = size * 0.7; // sudut 45 derajat
      const all = src.getPages();
      for (const p of pages(o.pages, all.length).map((i) => all[i])) {
        const { width, height } = p.getSize();
        p.drawText(o.text, {
          x: width / 2 - (w / 2) * c + (h / 2) * c, y: height / 2 - (w / 2) * c - (h / 2) * c,
          size, font, color: rgb(0.5, 0.5, 0.5), opacity, rotate: degrees(45),
        });
      }
      return [{ name: `${base(f.name)}_watermark.pdf`, bytes: await src.save() }];
    },
  },
  {
    id: 'pagenumbers', name: 'Page numbers', desc: 'Nomor halaman di bawah. Format: {n} = nomor, {total} = jumlah halaman.',
    accept: 'pdf', multi: false,
    fields: [
      { key: 'pos', label: 'Posisi', type: 'select', options: ['center', 'left', 'right'], value: 'center', labels: { center: 'Tengah', left: 'Kiri', right: 'Kanan' } },
      { key: 'fmt', label: 'Format', type: 'text', value: '{n} / {total}' },
      pagesField('Halaman yang diberi nomor'),
    ],
    async run([f], o) {
      const src = await load(f), font = await src.embedFont(StandardFonts.Helvetica), all = src.getPages(), size = 10;
      const on = new Set(pages(o.pages, all.length)); // nomor tetap nomor asli halaman
      all.forEach((p, i) => {
        if (!on.has(i)) return;
        const t = o.fmt.replaceAll('{n}', i + 1).replaceAll('{total}', all.length);
        const w = font.widthOfTextAtSize(t, size), pw = p.getWidth();
        const x = o.pos === 'left' ? 36 : o.pos === 'right' ? pw - 36 - w : (pw - w) / 2;
        p.drawText(t, { x, y: 24, size, font });
      });
      return [{ name: `${base(f.name)}_numbered.pdf`, bytes: await src.save() }];
    },
  },
  {
    id: 'jpg2pdf', name: 'JPG to PDF', desc: 'Satu gambar (JPG/PNG) = satu halaman, sesuai urutan daftar.',
    accept: 'image', multi: true, fields: [],
    async run(files) {
      const out = await PDFDocument.create();
      for (const f of files) {
        const b = f.buf, isJpg = b[0] === 0xff && b[1] === 0xd8, isPng = b[0] === 0x89 && b[1] === 0x50;
        if (!isJpg && !isPng) throw new Error(`"${f.name}" bukan JPG/PNG`);
        const img = isJpg ? await out.embedJpg(b) : await out.embedPng(b);
        out.addPage([img.width, img.height]).drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
      }
      return [{ name: 'images.pdf', bytes: await out.save() }];
    },
  },
  {
    id: 'office2pdf', name: 'Office to PDF', desc: 'Ubah dokumen Word, Excel, PowerPoint (juga ODT/ODS/ODP, RTF, TXT, CSV) jadi PDF memakai LibreOffice di komputer ini. Boleh banyak file: satu PDF per dokumen.',
    accept: 'office', multi: true, fields: [],
    async run(files) {
      const out = [];
      for (const [i, f] of files.entries()) {
        runctx.progress(`Mengonversi ${i + 1} dari ${files.length}: ${f.name}`);
        out.push({ name: `${base(f.name)}.pdf`, bytes: await office.convert(f.buf, f.name).catch((e) => { throw new Error(`${f.name}: ${e.message}`); }) });
      }
      return out;
    },
  },
  {
    id: 'protect', name: 'Protect PDF', desc: 'Kunci PDF dengan password (enkripsi AES-256). Password harus diketahui untuk membukanya, simpan baik-baik: tidak bisa dipulihkan.',
    accept: 'pdf', multi: false,
    fields: [
      { key: 'password', label: 'Password', type: 'password', value: '' },
      { key: 'confirm', label: 'Ulangi password', type: 'password', value: '' },
      ...[['print', 'Cetak'], ['extract', 'Salin teks'], ['modify', 'Ubah isi']].map(([key, label]) => (
        { key, label: `Izinkan: ${label}`, type: 'select', options: ['y', 'n'], value: 'y', labels: { y: 'Boleh', n: 'Tidak boleh' } })),
    ],
    async run([f], o) {
      if (!o.password) throw new Error('Isi password');
      if (o.password !== o.confirm) throw new Error('Password dan ulangannya tidak sama');
      // Password pemilik acak: pembatasan izin tidak bisa dicabut hanya dengan password buka.
      const owner = require('node:crypto').randomBytes(16).toString('hex');
      const { bytes } = await qpdf(f.buf, [
        '--encrypt', o.password, owner, '256',
        `--print=${o.print === 'y' ? 'full' : 'none'}`, `--extract=${o.extract}`, `--modify=${o.modify === 'y' ? 'all' : 'none'}`, '--',
      ]);
      return [{ name: `${base(f.name)}_protected.pdf`, bytes }];
    },
  },
  {
    id: 'unlock', name: 'Unlock PDF', desc: 'Hapus password dari PDF. Kosongkan password kalau PDF hanya dibatasi (cetak/salin) tapi bisa dibuka bebas.',
    accept: 'pdf', multi: false,
    fields: [{ key: 'password', label: 'Password PDF', type: 'password', value: '' }],
    async run([f], o) {
      const { bytes } = await qpdf(f.buf, [`--password=${o.password}`, '--decrypt']).catch((e) => {
        throw e.wrongPassword ? new Error(o.password ? 'Password salah' : 'PDF ini butuh password untuk dibuka') : e;
      });
      return [{ name: `${base(f.name)}_unlocked.pdf`, bytes }];
    },
  },
  {
    id: 'repair', name: 'Repair PDF', desc: 'Coba perbaiki PDF yang rusak (struktur file, tabel referensi). Tidak semua kerusakan bisa dipulihkan.',
    accept: 'pdf', multi: false, fields: [],
    async run([f]) {
      const { bytes } = await qpdf(f.buf, []).catch((e) => {
        throw new Error(`Tidak bisa diperbaiki: ${e.wrongPassword ? 'PDF terkunci, gunakan Unlock dulu' : e.detail || e.message}`);
      });
      return [{ name: `${base(f.name)}_repaired.pdf`, bytes }];
    },
  },
  {
    id: 'compress', name: 'Compress PDF', desc: 'Perkecil ukuran PDF dengan menurunkan resolusi gambar (Ghostscript). Teks tetap tajam; PDF dengan banyak foto paling terasa hasilnya.',
    accept: 'pdf', multi: false,
    fields: [{ key: 'level', label: 'Tingkat kompresi', type: 'select', options: ['ebook', 'screen', 'printer'], value: 'ebook',
      labels: { ebook: 'Seimbang (150 dpi)', screen: 'Paling kecil (72 dpi)', printer: 'Kualitas tinggi (300 dpi)' } }],
    async run([f], o) {
      if (!['ebook', 'screen', 'printer'].includes(o.level)) throw new Error('Tingkat kompresi tidak dikenal');
      const out = await gsPdf(f.buf, o.level), a = f.buf.length, b = out.length, mb = (n) => (n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(2) + ' MB');
      // Hasil yang malah lebih besar tidak berguna: pakai file asli.
      if (b >= a) return [{ name: `${base(f.name)}_compressed.pdf`, bytes: f.buf, note: `Sudah optimal: ukuran tidak bisa dikecilkan (${mb(a)}), file asli disalin.` }];
      return [{ name: `${base(f.name)}_compressed.pdf`, bytes: out, note: `Ukuran ${mb(a)} → ${mb(b)} (hemat ${Math.round((1 - b / a) * 100)}%)` }];
    },
  },
  {
    id: 'ocr', name: 'OCR PDF', desc: 'Ubah PDF hasil scan jadi PDF yang teksnya bisa dicari dan disalin (Tesseract). Halaman diproses sebagai gambar: proses lama untuk file besar, dan teks/vektor asli ikut jadi gambar.',
    accept: 'pdf', multi: false,
    fields: [{ key: 'lang', label: 'Bahasa dokumen', type: 'select', options: ['ind+eng', 'ind', 'eng'], value: 'ind+eng', labels: { 'ind+eng': 'Indonesia + Inggris', ind: 'Indonesia', eng: 'Inggris' } }],
    async run([f], o) {
      return [{ name: `${base(f.name)}_ocr.pdf`, bytes: await ocrPdf(f.buf, o.lang) }];
    },
  },
  {
    id: 'pdfa', name: 'PDF/A', desc: 'Ubah PDF ke format arsip PDF/A (font disematkan, warna sRGB). Fitur yang tidak boleh ada di PDF/A, seperti enkripsi atau JavaScript, dibuang. Tidak ada validator bawaan: untuk keperluan resmi, cek hasilnya dengan veraPDF.',
    accept: 'pdf', multi: false,
    fields: [{ key: 'level', label: 'Versi PDF/A', type: 'select', options: ['2', '1', '3'], value: '2', labels: { 2: 'PDF/A-2b (disarankan)', 1: 'PDF/A-1b (paling kompatibel)', 3: 'PDF/A-3b' } }],
    async run([f], o) {
      if (!['1', '2', '3'].includes(o.level)) throw new Error('Versi PDF/A tidak dikenal');
      return [{ name: `${base(f.name)}_pdfa.pdf`, bytes: await gsPdfa(f.buf, o.level) }];
    },
  },
  {
    id: 'pdf2jpg', name: 'PDF to JPG', desc: 'Simpan halaman PDF sebagai gambar JPG, satu file per halaman. Kosongkan halaman = semua.',
    accept: 'pdf', multi: false,
    fields: [
      { key: 'dpi', label: 'Resolusi', type: 'select', options: ['150', '72', '300'], value: '150', labels: { 72: '72 dpi (kecil, untuk layar)', 150: '150 dpi (seimbang)', 300: '300 dpi (tajam, untuk cetak)' } },
      { key: 'quality', label: 'Kualitas JPG', type: 'select', options: ['80', '60', '95'], value: '80', labels: { 60: 'Rendah (file kecil)', 80: 'Sedang', 95: 'Tinggi (file besar)' } },
      pagesField('Halaman yang diubah'),
    ],
    async run([f], o) {
      if (!['72', '150', '300'].includes(o.dpi) || !['60', '80', '95'].includes(o.quality)) throw new Error('Resolusi atau kualitas tidak dikenal');
      const n = (await load(f)).getPageCount(), idx = pages(o.pages, n);
      const imgs = await gsJpg(f.buf, idx.map((i) => i + 1).join(','), o.dpi, o.quality);
      return imgs.map((bytes, i) => ({ name: `${base(f.name)}_${i + 1}.jpg`, ext: 'jpg', bytes }));
    },
  },
  {
    id: 'sign', name: 'Sign PDF', desc: 'Bubuhkan tanda tangan gambar (gambar sendiri di kotak) ke halaman PDF. Ini tanda tangan visual, bukan tanda tangan digital bersertifikat.',
    accept: 'pdf', multi: false,
    fields: [
      { key: 'signature', label: 'Tanda tangan (gambar di kotak)', type: 'signature', value: '' },
      { key: 'pos', label: 'Posisi', type: 'select', options: ['rb', 'lb', 'cb', 'cm', 'rt', 'lt'], value: 'rb',
        labels: { rb: 'Kanan bawah', lb: 'Kiri bawah', cb: 'Tengah bawah', cm: 'Tengah halaman', rt: 'Kanan atas', lt: 'Kiri atas' } },
      { key: 'size', label: 'Lebar (% lebar halaman)', type: 'number', value: '25' },
      pagesField('Halaman yang ditandatangani'),
    ],
    async run([f], o) {
      const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(o.signature || '');
      if (!m || m[1].length > 2_000_000) throw new Error('Gambar tanda tangan dulu di kotak');
      if (!/^[lcr][tmb]$/.test(o.pos)) throw new Error('Posisi tidak dikenal');
      const pct = Math.min(Math.max(num(o.size, 'Lebar'), 5), 80);
      const src = await load(f);
      const img = await src.embedPng(Buffer.from(m[1], 'base64')).catch(() => { throw new Error('Gambar tanda tangan tidak valid'); });
      const all = src.getPages();
      for (const p of pages(o.pages, all.length).map((i) => all[i])) {
        const box = p.getMediaBox(), mg = 36;
        let w = (box.width * pct) / 100, h = (w * img.height) / img.width;
        if (h > box.height / 2) { h = box.height / 2; w = (h * img.width) / img.height; }
        const x = box.x + (o.pos[0] === 'l' ? mg : o.pos[0] === 'r' ? box.width - w - mg : (box.width - w) / 2);
        const y = box.y + (o.pos[1] === 'b' ? mg : o.pos[1] === 't' ? box.height - h - mg : (box.height - h) / 2);
        p.drawImage(img, { x, y, width: w, height: h });
      }
      return [{ name: `${base(f.name)}_signed.pdf`, bytes: await src.save() }];
    },
  },
  {
    id: 'redact', name: 'Redact PDF', desc: 'Hitamkan area tertentu secara permanen. Halaman yang ditandai diubah jadi gambar, jadi teks di bawah area hitam benar-benar hilang (tidak bisa disalin atau dicari lagi).',
    accept: 'pdf', multi: false,
    fields: [
      { key: 'boxes', label: 'Area yang dihitamkan', type: 'boxes', value: '{}',
        help: 'Klik sebuah halaman untuk membukanya, lalu seret di atas halaman untuk menandai area. Klik area hitam untuk menghapusnya.' },
      { key: 'dpi', label: 'Resolusi halaman yang dihitamkan', type: 'select', options: ['200', '150', '300'], value: '200', labels: { 150: '150 dpi (file kecil)', 200: '200 dpi (seimbang)', 300: '300 dpi (tajam)' } },
    ],
    async run([f], o) {
      if (!['150', '200', '300'].includes(o.dpi)) throw new Error('Resolusi tidak dikenal');
      let spec;
      try { spec = JSON.parse(o.boxes || '{}'); } catch { throw new Error('Data area tidak valid'); }
      const src = await load(f), work = await load(f), n = src.getPageCount();
      // boxes: { "halaman": [[x0,y0,x1,y1], ...] } dalam pecahan 0..1 dari halaman yang tampil (kiri-atas), jadi sudah memperhitungkan rotasi.
      const marked = new Map();
      let total = 0;
      for (const [k, list] of Object.entries(spec)) {
        if (!Array.isArray(list) || !list.length) continue;
        const pg = Number(k);
        if (!Number.isInteger(pg) || pg < 1 || pg > n) throw new Error('Halaman area di luar dokumen');
        for (const b of list) {
          if (!Array.isArray(b) || b.length !== 4 || b.some((v) => !Number.isFinite(v) || v < 0 || v > 1) || b[0] >= b[2] || b[1] >= b[3]) throw new Error('Data area tidak valid');
          if (++total > 5000) throw new Error('Terlalu banyak area');
        }
        marked.set(pg - 1, list);
      }
      if (!marked.size) throw new Error('Tandai minimal satu area di halaman');
      const wp = work.getPages(), disp = new Map(); // ukuran halaman tampil (pt)
      for (const [i, list] of marked) {
        const p = wp[i], g = pageGeom(p);
        disp.set(i, [g.dispW, g.dispH]);
        for (const [x0, y0, x1, y1] of list) {
          const a = g.map(x0, y0), b = g.map(x1, y1);
          p.drawRectangle({ x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), width: Math.abs(a[0] - b[0]), height: Math.abs(a[1] - b[1]), color: rgb(0, 0, 0), borderWidth: 0 });
        }
      }
      // Kotak hitam sudah ada di halaman kerja; render jadi JPEG supaya hitamnya terbakar ke piksel.
      const order = [...marked.keys()].sort((a, b) => a - b);
      const jpgs = await gsJpg(Buffer.from(await work.save()), order.map((i) => i + 1).join(','), o.dpi, '90');
      if (jpgs.length !== order.length) throw new Error('Gagal merender halaman');
      // Dokumen baru: halaman asli yang ditandai TIDAK disalin, jadi tidak ada sisa teks di file.
      const out = await PDFDocument.create();
      const keep = src.getPageIndices().filter((i) => !marked.has(i));
      const copied = new Map((await out.copyPages(src, keep)).map((p, j) => [keep[j], p]));
      for (let i = 0; i < n; i++) {
        if (copied.has(i)) { out.addPage(copied.get(i)); continue; }
        const [w, h] = disp.get(i), img = await out.embedJpg(jpgs[order.indexOf(i)]);
        out.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
      }
      return [{ name: `${base(f.name)}_redacted.pdf`, bytes: await out.save() }];
    },
  },
  {
    id: 'compare', name: 'Compare PDF', desc: 'Bandingkan dua PDF halaman demi halaman dan lihat bagian yang berbeda (ditandai merah). File pertama = versi lama, kedua = versi baru.',
    accept: 'pdf', multi: true,
    fields: [
      { key: 'sens', label: 'Kepekaan', type: 'select', options: ['normal', 'high', 'low'], value: 'normal', labels: { normal: 'Normal', high: 'Tinggi (perbedaan warna tipis ikut)', low: 'Rendah (hanya perbedaan jelas)' } },
      { key: 'only', label: 'Tampilkan', type: 'select', options: ['diff', 'all'], value: 'diff', labels: { diff: 'Hanya halaman yang berbeda', all: 'Semua halaman' } },
    ],
    async run() { throw new Error('Compare dijalankan di tampilan, bukan menghasilkan file'); },
  },
  {
    id: 'edit', name: 'Edit PDF', desc: 'Tambahkan teks, sorotan, kotak, coretan tangan, dan gambar di atas halaman PDF. Isi asli PDF tidak diubah atau dihapus: semua tambahan berada di lapisan atas halaman.',
    accept: 'pdf', multi: false,
    fields: [{ key: 'items', label: 'Perubahan', type: 'items', value: '{}',
      help: 'Klik sebuah halaman untuk membukanya, lalu pakai bilah alat di atas halaman: Pilih (geser/ubah ukuran), Teks, Sorot, Kotak, Coret, dan Gambar. Ctrl+Z membatalkan, Delete menghapus item terpilih.' }],
    async run([f], o) {
      let spec;
      try { spec = JSON.parse(o.items || '{}'); } catch { throw new Error('Data perubahan tidak valid'); }
      const src = await load(f), n = src.getPageCount(), all = src.getPages();
      const bad = () => new Error('Data perubahan tidak valid');
      const fr = (v) => Number.isFinite(v) && v >= -2 && v <= 3;
      const pos = (v) => Number.isFinite(v) && v > 0 && v <= 3;
      const color = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
      const inRange = (v, a, b) => Number.isFinite(v) && v >= a && v <= b;
      let total = 0;
      const marked = new Map();
      for (const [k, list] of Object.entries(spec)) {
        if (!Array.isArray(list) || !list.length) continue;
        const pg = Number(k);
        if (!Number.isInteger(pg) || pg < 1 || pg > n) throw new Error('Halaman perubahan di luar dokumen');
        for (const it of list) {
          if (!it || typeof it !== 'object' || ++total > 2000) throw bad();
          const box = fr(it.x) && fr(it.y) && pos(it.w) && pos(it.h);
          const ok = {
            text: () => fr(it.x) && fr(it.y) && typeof it.text === 'string' && it.text.length <= 5000 && inRange(it.size, 4, 200) && color(it.color) && (it.font === undefined || ['sans', 'serif', 'mono'].includes(it.font)) && (it.cover === undefined || (it.cover && fr(it.cover.x) && fr(it.cover.y) && pos(it.cover.w) && pos(it.cover.h) && color(it.cover.color))),
            rect: () => box && color(it.color) && inRange(it.width, 0.5, 20),
            hl: () => box && color(it.color),
            draw: () => Array.isArray(it.pts) && it.pts.length >= 2 && it.pts.length <= 5000 && it.pts.every((q) => Array.isArray(q) && fr(q[0]) && fr(q[1])) && color(it.color) && inRange(it.width, 0.5, 40),
            img: () => box && typeof it.data === 'string' && it.data.length <= 12_000_000 && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(it.data),
          }[it.t];
          if (!ok || !ok()) throw bad();
        }
        marked.set(pg - 1, list);
      }
      if (!marked.size) throw new Error('Tambahkan minimal satu item di halaman');
      // font standar PDF (tanpa menyematkan font): sans=Helvetica, serif=Times, mono=Courier; indeks = tebal + 2*miring
      const FONTS = { sans: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'], serif: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'], mono: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique'] };
      const fontCache = new Map();
      const getFont = async (it) => {
        const nm = FONTS[it.font || 'sans'][(it.bold ? 1 : 0) + (it.italic ? 2 : 0)];
        if (!fontCache.has(nm)) fontCache.set(nm, await src.embedFont(StandardFonts[nm]));
        return fontCache.get(nm);
      };
      const imgs = new Map();
      const image = async (data) => {
        if (!imgs.has(data)) {
          const bytes = Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
          imgs.set(data, await (data.startsWith('data:image/png') ? src.embedPng(bytes) : src.embedJpg(bytes)).catch(() => { throw new Error('Gambar tidak valid'); }));
        }
        return imgs.get(data);
      };
      for (const [i, list] of marked) {
        const p = all[i], g = pageGeom(p), rot = degrees(g.R);
        // kotak tampil (x,y = kiri-atas, w,h pecahan) -> asal kiri-bawah di ruang halaman asli; putaran R menjaga tampilan tetap tegak
        const frame = (it) => { const [x, y] = g.map(it.x, it.y + it.h); return { x, y, width: it.w * g.dispW, height: it.h * g.dispH, rotate: rot }; };
        for (const it of list) {
          if (it.t === 'text') {
            // cover = kotak berwarna latar yang menutup teks asli di bawahnya (Edit teks asli)
            if (it.cover) p.drawRectangle({ ...frame(it.cover), color: hexColor(it.cover.color), borderWidth: 0 });
            const font = await getFont(it);
            it.text.split('\n').forEach((line, j) => {
              if (!line) return;
              try { font.widthOfTextAtSize(line, it.size); } catch { throw new Error('Teks memuat karakter non-Latin yang belum didukung'); }
              const [x, y] = g.map(it.x, it.y + (it.size * (0.8 + j * 1.2)) / g.dispH);
              p.drawText(line, { x, y, size: it.size, font, color: hexColor(it.color), rotate: rot });
            });
          } else if (it.t === 'rect') {
            p.drawRectangle({ ...frame(it), borderColor: hexColor(it.color), borderWidth: it.width, ...(it.fill ? { color: hexColor(it.color) } : {}) });
          } else if (it.t === 'hl') {
            p.drawRectangle({ ...frame(it), color: hexColor(it.color), opacity: 0.35, borderWidth: 0 });
          } else if (it.t === 'draw') {
            for (let j = 1; j < it.pts.length; j++) {
              const [x0, y0] = g.map(...it.pts[j - 1]), [x1, y1] = g.map(...it.pts[j]);
              p.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: it.width, color: hexColor(it.color), lineCap: LineCapStyle.Round });
            }
          } else {
            p.drawImage(await image(it.data), frame(it));
          }
        }
      }
      return [{ name: `${base(f.name)}_edited.pdf`, bytes: await src.save() }];
    },
  },
];

// Info tampilan (grup menu, label tombol, akhiran nama hasil, jumlah file minimal) dipisah dari logika.
const META = {
  merge: { group: 'Atur', action: 'Gabungkan PDF', suffix: '_merged', min: 2 },
  // preview = jenis pratinjau langsung di thumbnail; required = kolom yang wajib diisi
  split: { group: 'Atur', action: 'Pecah PDF', suffix: '_split', multiOut: 'bagian', preview: 'split' },
  organize: { group: 'Atur', action: 'Simpan urutan', suffix: '_organized', preview: 'organize', required: 'order' },
  rotate: { group: 'Atur', action: 'Putar halaman', suffix: '_rotated', preview: 'rotate' },
  crop: { group: 'Atur', action: 'Potong margin', suffix: '_cropped', preview: 'crop' },
  watermark: { group: 'Edit', action: 'Tambah watermark', suffix: '_watermark', preview: 'watermark' },
  pagenumbers: { group: 'Edit', action: 'Tambah nomor', suffix: '_numbered', preview: 'pagenumbers' },
  jpg2pdf: { group: 'Convert', action: 'Buat PDF', suffix: '' },
  protect: { group: 'Keamanan', action: 'Kunci PDF', suffix: '_protected', required: 'password' },
  unlock: { group: 'Keamanan', action: 'Buka kunci', suffix: '_unlocked' },
  compress: { group: 'Optimasi', action: 'Kecilkan PDF', suffix: '_compressed' },
  office2pdf: { group: 'Convert', action: 'Konversi ke PDF', suffix: '', needsOffice: true, multiOut: 'dokumen', batch: true },
  pdf2jpg: { group: 'Convert', action: 'Simpan sebagai JPG', suffix: '', multiOut: 'halaman', preview: 'pdf2jpg', ext: 'jpg' },
  compare: { group: 'Edit', action: 'Bandingkan', suffix: '', min: 2, max: 2, view: 'compare' },
  edit: { group: 'Edit', action: 'Simpan perubahan', suffix: '_edited', preview: 'edit' },
  redact: { group: 'Edit', action: 'Hitamkan permanen', suffix: '_redacted', preview: 'redact' },
  sign: { group: 'Edit', action: 'Tanda tangani', suffix: '_signed', preview: 'sign', required: 'signature' },
  pdfa: { group: 'Optimasi', action: 'Ubah ke PDF/A', suffix: '_pdfa' },
  ocr: { group: 'Optimasi', action: 'Jalankan OCR', suffix: '_ocr' },
  repair: { group: 'Keamanan', action: 'Perbaiki PDF', suffix: '_repaired' },
};
tools.forEach((t) => Object.assign(t, META[t.id]));
// Menu dikelompokkan per grup (urutan di dalam grup tetap sesuai daftar di atas).
const GROUPS = ['Atur', 'Edit', 'Convert', 'Keamanan', 'Optimasi'];
tools.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group));

// Nama file hasil dari pengguna: buang karakter terlarang Windows dan path, supaya tidak bisa keluar dari folder tujuan.
function safeName(s) {
  const n = String(s ?? '').replace(/\.pdf$/i, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().replace(/[. ]+$/, '').slice(0, 120);
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n) ? `_${n}` : n;
}

// Satu hasil -> "nama.pdf"; banyak hasil -> "nama_1.pdf", "nama_2.pdf". Nama kosong = pakai nama bawaan tool.
function renamed(results, name) {
  const n = safeName(name);
  if (!n) return results;
  return results.map((r, i) => ({ ...r, name: `${results.length === 1 ? n : `${n}_${i + 1}`}.${r.ext || 'pdf'}` }));
}

module.exports = { tools, pages, safeName, renamed };
