const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument } = require('pdf-lib');
const { tools, pages, safeName, renamed } = require('./tools');

const T = Object.fromEntries(tools.map((t) => [t.id, t]));
const defaults = (t) => Object.fromEntries(t.fields.map((f) => [f.key, f.value]));

async function makePdf(n) {
  const d = await PDFDocument.create();
  for (let i = 0; i < n; i++) d.addPage([200, 300]);
  return { name: `doc${n}.pdf`, buf: Buffer.from(await d.save()) };
}
const count = async (bytes) => (await PDFDocument.load(bytes)).getPageCount();

test('pages: rentang valid dan tidak valid', () => {
  assert.deepEqual(pages('1-2,5', 5), [0, 1, 4]);
  assert.equal(pages('', 3).length, 3);
  assert.throws(() => pages('6', 5), /di luar/);
  assert.throws(() => pages('abc', 5), /tidak valid/);
  assert.throws(() => pages('3-1', 5), /di luar/);
});

test('merge', async () => {
  const [r] = await T.merge.run([await makePdf(2), await makePdf(3)], {});
  assert.equal(await count(r.bytes), 5);
  await assert.rejects(T.merge.run([await makePdf(2)], {}), /minimal 2/);
});

test('split: per halaman dan per rentang', async () => {
  const f = await makePdf(4);
  assert.equal((await T.split.run([f], { ranges: '' })).length, 4);
  const r = await T.split.run([f], { ranges: '1-3,4' });
  assert.deepEqual(await Promise.all(r.map((x) => count(x.bytes))), [3, 1]);
});

test('organize: urut ulang dan hapus', async () => {
  const [r] = await T.organize.run([await makePdf(4)], { order: '3,1' });
  assert.equal(await count(r.bytes), 2);
  await assert.rejects(T.organize.run([await makePdf(4)], { order: '' }), /Isi urutan/);
});

test('rotate', async () => {
  const [r] = await T.rotate.run([await makePdf(2)], { angle: '90', pages: '1' });
  const d = await PDFDocument.load(r.bytes);
  assert.deepEqual(d.getPages().map((p) => p.getRotation().angle), [90, 0]);
});

test('crop dan validasi margin', async () => {
  const f = await makePdf(1);
  const [r] = await T.crop.run([f], { top: '10', right: '10', bottom: '10', left: '10' });
  const box = (await PDFDocument.load(r.bytes)).getPage(0).getCropBox();
  assert.deepEqual([box.width, box.height], [180, 280]);
  await assert.rejects(T.crop.run([f], { top: '200', right: '0', bottom: '200', left: '0' }), /terlalu besar/);
});

test('watermark dan page numbers menghasilkan PDF valid', async () => {
  const f = await makePdf(2);
  assert.equal(await count((await T.watermark.run([f], defaults(T.watermark)))[0].bytes), 2);
  assert.equal(await count((await T.pagenumbers.run([f], defaults(T.pagenumbers)))[0].bytes), 2);
  await assert.rejects(T.watermark.run([f], { ...defaults(T.watermark), text: 'こんにちは' }), /non-Latin/);
});

test('jpg2pdf: PNG masuk, file lain ditolak', async () => {
  // PNG 1x1 valid
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
  const [r] = await T.jpg2pdf.run([{ name: 'a.png', buf: png }], {});
  assert.equal(await count(r.bytes), 1);
  await assert.rejects(T.jpg2pdf.run([{ name: 'x.txt', buf: Buffer.from('hello') }], {}), /bukan JPG/);
});

test('file bukan PDF ditolak dengan pesan jelas', async () => {
  await assert.rejects(T.rotate.run([{ name: 'x.pdf', buf: Buffer.from('bukan pdf') }], { angle: '90', pages: '' }), /rusak atau bukan PDF/);
});

test('safeName: buang path, karakter terlarang, nama reservasi Windows', () => {
  assert.equal(safeName('laporan.pdf'), 'laporan');
  assert.equal(safeName('..\\..\\evil/x'), '.._.._evil_x');
  assert.equal(safeName('a:b*c?'), 'a_b_c_');
  assert.equal(safeName('  nama.  '), 'nama');
  assert.equal(safeName('CON'), '_CON');
  assert.equal(safeName('   '), '');
  assert.ok(!/[\\/]/.test(safeName('../../x')));
});

test('renamed: satu hasil, banyak hasil, nama kosong', () => {
  const r = (n) => Array.from({ length: n }, (_, i) => ({ name: `asli${i}.pdf`, bytes: 1 }));
  assert.deepEqual(renamed(r(1), 'baru').map((x) => x.name), ['baru.pdf']);
  assert.deepEqual(renamed(r(2), 'baru').map((x) => x.name), ['baru_1.pdf', 'baru_2.pdf']);
  assert.deepEqual(renamed(r(1), '  ').map((x) => x.name), ['asli0.pdf']);
});

test('semua tool punya info tampilan (grup, tombol, akhiran nama)', () => {
  for (const t of tools) assert.ok(t.group && t.action && typeof t.suffix === 'string', t.id);
});

test('watermark: hanya halaman yang dipilih', async () => {
  const [r] = await T.watermark.run([await makePdf(3)], { ...defaults(T.watermark), pages: '2-3' });
  const d = await PDFDocument.load(r.bytes);
  assert.deepEqual(d.getPages().map((p) => Boolean(p.node.Contents())), [false, true, true]);
  await assert.rejects(T.watermark.run([await makePdf(3)], { ...defaults(T.watermark), pages: '9' }), /di luar/);
});

test('crop dan page numbers: hanya halaman yang dipilih', async () => {
  const f = await makePdf(2);
  const [c] = await T.crop.run([f], { top: '10', right: '10', bottom: '10', left: '10', pages: '1' });
  const boxes = (await PDFDocument.load(c.bytes)).getPages().map((p) => p.getCropBox().width);
  assert.deepEqual(boxes, [180, 200]);
  const [n] = await T.pagenumbers.run([f], { ...defaults(T.pagenumbers), pages: '2' });
  const d = await PDFDocument.load(n.bytes);
  assert.deepEqual(d.getPages().map((p) => Boolean(p.node.Contents())), [false, true]);
});

test('protect lalu unlock (qpdf): password tepat, salah, dan karakter aneh', async () => {
  const f = await makePdf(2);
  const pw = `mix "q" ${String.fromCharCode(92)}x #y @z ünï`;
  const opts = { ...defaults(T.protect), password: pw, confirm: pw };
  await assert.rejects(T.protect.run([f], { ...opts, confirm: 'beda' }), /tidak sama/);
  await assert.rejects(T.protect.run([f], { ...opts, password: '', confirm: '' }), /Isi password/);
  const [p] = await T.protect.run([f], opts);
  assert.match(Buffer.from(p.bytes).toString('latin1'), /\/Encrypt/);
  const locked = { name: p.name, buf: Buffer.from(p.bytes) };
  await assert.rejects(T.unlock.run([locked], { password: 'salah' }), /Password salah/);
  await assert.rejects(T.unlock.run([locked], { password: '' }), /butuh password/);
  const [u] = await T.unlock.run([locked], { password: pw });
  assert.equal(await count(u.bytes), 2);
});

test('repair (qpdf): PDF terpotong diperbaiki, sampah ditolak', async () => {
  const f = await makePdf(3);
  const broken = { name: 'rusak.pdf', buf: Buffer.from(f.buf.toString('latin1').replace(/startxref\s+\d+/, 'startxref 7'), 'latin1') }; // offset xref salah
  const [r] = await T.repair.run([broken], {});
  assert.equal(await count(r.bytes), 3);
  await assert.rejects(T.repair.run([{ name: 'x.pdf', buf: Buffer.from('bukan pdf') }], {}), /Tidak bisa diperbaiki/);
});

// PNG 800x600 acak: PDF-nya besar, jadi kompresi gambar terasa.
async function bigImagePdf() {
  const zlib = require('node:zlib');
  const w = 800, h = 600, raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let i = 1; i <= w * 3; i++) raw[y * (w * 3 + 1) + i] = (Math.sin(y * i) * 127 + 128) & 255;
  const crc = (b) => { let c, t = ~0; for (const x of b) { c = (t ^ x) & 255; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t = (t >>> 8) ^ c; } return ~t >>> 0; };
  const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), l = Buffer.alloc(4), c = Buffer.alloc(4); l.writeUInt32BE(d.length); c.writeUInt32BE(crc(b)); return Buffer.concat([l, b, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
  const d = await PDFDocument.create(), img = await d.embedPng(png);
  d.addPage([400, 300]).drawImage(img, { x: 0, y: 0, width: 400, height: 300 });
  return { name: 'foto.pdf', buf: Buffer.from(await d.save()) };
}

test('compress (Ghostscript): gambar mengecil, PDF tetap valid; input tak valid ditolak', async () => {
  const f = await bigImagePdf();
  const [r] = await T.compress.run([f], { level: 'screen' });
  assert.ok(r.bytes.length < f.buf.length / 2, `${f.buf.length} -> ${r.bytes.length}`);
  assert.match(r.note, /hemat/);
  assert.equal(await count(r.bytes), 1);
  await assert.rejects(T.compress.run([f], { level: '/x' }), /tidak dikenal/);
  await assert.rejects(T.compress.run([{ name: 'x.pdf', buf: Buffer.from('bukan pdf') }], { level: 'ebook' }), /Ghostscript gagal/);
  const small = await makePdf(1); // sudah kecil: tidak boleh jadi lebih besar
  const [s] = await T.compress.run([small], { level: 'ebook' });
  assert.ok(s.bytes.length <= small.buf.length + 0);
});

test('ocr (Tesseract): PDF scan jadi bisa dicari, teks terbaca', async () => {
  const fsp = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
  const { StandardFonts } = require('pdf-lib');
  const { gsRun } = require('./gs');
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ocrtest-'));
  try {
    const src = await PDFDocument.create(), font = await src.embedFont(StandardFonts.HelveticaBold);
    src.addPage([420, 200]).drawText('LAPORAN KEUANGAN 2025', { x: 20, y: 90, size: 28, font });
    await fsp.writeFile(path.join(dir, 's.pdf'), await src.save());
    await gsRun(['-sDEVICE=png16m', '-r200', `-sOutputFile=${path.join(dir, 's.png')}`, path.join(dir, 's.pdf')]);
    const scan = await PDFDocument.create(), img = await scan.embedPng(await fsp.readFile(path.join(dir, 's.png')));
    scan.addPage([420, 200]).drawImage(img, { x: 0, y: 0, width: 420, height: 200 });
    const f = { name: 'scan.pdf', buf: Buffer.from(await scan.save()) };
    await assert.rejects(T.ocr.run([f], { lang: 'xx' }), /tidak dikenal/);
    const [r] = await T.ocr.run([f], { lang: 'ind+eng' });
    assert.equal(await count(r.bytes), 1);
    await fsp.writeFile(path.join(dir, 'o.pdf'), r.bytes);
    const { out } = await gsRun(['-sDEVICE=txtwrite', '-sOutputFile=-', path.join(dir, 'o.pdf')]);
    assert.match(out.toUpperCase(), /LAPORAN\s+KEUANGAN\s+2025/);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
});

test('office2pdf (LibreOffice): txt dan csv jadi PDF; tanpa LibreOffice / tipe salah ditolak', async () => {
  const office = require('./office');
  const exe = office.detect();
  if (!exe) return; // LibreOffice tidak terpasang di mesin ini
  const os = require('node:os'), path = require('node:path');
  office.configure({ soffice: exe, profile: path.join(os.tmpdir(), 'zerotrustpdf-test-lo') });
  const [a] = await T.office2pdf.run([{ name: 'catatan.txt', buf: Buffer.from('Halo dari ZeroTrustPDF\nBaris dua') }]);
  assert.equal(a.name, 'catatan.pdf');
  assert.equal(await count(a.bytes), 1);
  const [b] = await T.office2pdf.run([{ name: 'data.csv', buf: Buffer.from('nama,nilai\nA,1\nB,2') }]);
  assert.equal(await count(b.bytes), 1);
  await assert.rejects(T.office2pdf.run([{ name: 'x.exe', buf: Buffer.from('x') }]), /tidak didukung/);
  office.configure({ soffice: 'C:\nope\soffice.exe' });
  await assert.rejects(T.office2pdf.run([{ name: 'a.txt', buf: Buffer.from('x') }]), /belum diatur/);
});

test('pdfa (Ghostscript): hasil memuat penanda PDF/A, tiap versi', async () => {
  const f = await makePdf(2);
  await assert.rejects(T.pdfa.run([f], { level: '9' }), /tidak dikenal/);
  for (const level of ['1', '2', '3']) {
    const [r] = await T.pdfa.run([f], { level });
    assert.equal(await count(r.bytes), 2);
    const txt = Buffer.from(r.bytes).toString('latin1');
    assert.match(txt, new RegExp(`pdfaid:part='${level}'`));
    assert.match(txt, /OutputIntent/);
  }
  await assert.rejects(T.pdfa.run([{ name: 'x.pdf', buf: Buffer.from('bukan pdf') }], { level: '2' }), /Ghostscript gagal/);
});

test('pdf2jpg (Ghostscript): halaman terpilih jadi JPG valid; renamed memakai ekstensi hasil', async () => {
  const f = await makePdf(4);
  const all = await T.pdf2jpg.run([f], { ...defaults(T.pdf2jpg) });
  assert.equal(all.length, 4);
  assert.ok(all.every((r) => r.ext === 'jpg' && r.bytes[0] === 0xff && r.bytes[1] === 0xd8));
  const some = await T.pdf2jpg.run([f], { ...defaults(T.pdf2jpg), pages: '2,4' });
  assert.equal(some.length, 2);
  assert.deepEqual(renamed(some, 'foto').map((r) => r.name), ['foto_1.jpg', 'foto_2.jpg']);
  assert.equal(renamed(some.slice(0, 1), 'foto')[0].name, 'foto.jpg');
  await assert.rejects(T.pdf2jpg.run([f], { ...defaults(T.pdf2jpg), pages: '9' }), /di luar/);
  await assert.rejects(T.pdf2jpg.run([f], { ...defaults(T.pdf2jpg), dpi: '1' }), /tidak dikenal/);
});

test('sign: gambar masuk ke halaman terpilih; input tidak valid ditolak', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const f = await makePdf(3);
  const o = { ...defaults(T.sign), signature: png, pages: '2' };
  const [r] = await T.sign.run([f], o);
  const d = await PDFDocument.load(r.bytes);
  assert.deepEqual(d.getPages().map((p) => Boolean(p.node.Contents())), [false, true, false]);
  assert.equal(r.name, 'doc3_signed.pdf');
  await assert.rejects(T.sign.run([f], { ...o, signature: '' }), /Gambar tanda tangan/);
  await assert.rejects(T.sign.run([f], { ...o, signature: 'data:image/png;base64,AAAA' }), /tidak valid/);
  await assert.rejects(T.sign.run([f], { ...o, pos: 'zz' }), /Posisi/);
  await assert.rejects(T.sign.run([f], { ...o, pages: '9' }), /di luar/);
  for (const pos of ['rb', 'lb', 'cb', 'cm', 'rt', 'lt']) await T.sign.run([f], { ...o, pos, size: '80' });
});

// Render halaman pertama jadi gambar abu-abu (PGM) dan kembalikan { w, h, px(u, v) } dengan u,v pecahan dari kiri-atas.
async function gray(bytes) {
  const fsp = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
  const { gsRun } = require('./gs');
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'pgm-'));
  try {
    await fsp.writeFile(path.join(dir, 'a.pdf'), bytes);
    await gsRun(['-sDEVICE=pgmraw', '-r72', '-dUseCropBox', '-dFirstPage=1', '-dLastPage=1', `-sOutputFile=${path.join(dir, 'a.pgm')}`, path.join(dir, 'a.pdf')]);
    const b = await fsp.readFile(path.join(dir, 'a.pgm')), m = /^P5\s+(?:#[^\n]*\n\s*)*(\d+)\s+(\d+)\s+255\s/.exec(b.subarray(0, 120).toString('latin1'));
    const w = +m[1], h = +m[2], data = b.subarray(m[0].length);
    return { w, h, px: (u, v) => data[Math.min(h - 1, Math.floor(v * h)) * w + Math.min(w - 1, Math.floor(u * w))] };
  } finally {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

test('redact: kotak hitam tepat di posisi tampil untuk semua rotasi halaman', async () => {
  const { degrees } = require('pdf-lib');
  for (const R of [0, 90, 180, 270]) {
    const d = await PDFDocument.create(), p = d.addPage([200, 300]);
    p.setRotation(degrees(R));
    const f = { name: 'r.pdf', buf: Buffer.from(await d.save()) };
    const box = [0.1, 0.1, 0.4, 0.2];
    const [r] = await T.redact.run([f], { ...defaults(T.redact), boxes: JSON.stringify({ 1: [box] }) });
    const g = await gray(r.bytes);
    assert.equal(R % 180 ? g.w > g.h : g.w < g.h, true, `orientasi R=${R}`);
    assert.equal(g.px(0.25, 0.15), 0, `dalam kotak R=${R}`);
    assert.equal(g.px(0.75, 0.15), 255, `cermin horizontal R=${R}`);
    assert.equal(g.px(0.25, 0.85), 255, `cermin vertikal R=${R}`);
  }
});

test('redact: teks di halaman yang ditandai hilang dari file; halaman lain utuh', async () => {
  const { StandardFonts } = require('pdf-lib');
  const { gsRun } = require('./gs');
  const d = await PDFDocument.create(), font = await d.embedFont(StandardFonts.Helvetica);
  d.addPage([300, 200]).drawText('RAHASIANOMORKTP', { x: 20, y: 100, size: 20, font });
  d.addPage([300, 200]).drawText('HALAMANLAIN', { x: 20, y: 100, size: 20, font });
  const f = { name: 'dok.pdf', buf: Buffer.from(await d.save()) };
  const [r] = await T.redact.run([f], { ...defaults(T.redact), boxes: JSON.stringify({ 1: [[0.02, 0.4, 0.9, 0.6]] }) });
  assert.equal(await count(r.bytes), 2);
  // pdf-lib menulis teks standar sebagai hex; tidak boleh ada sisa di objek yatim sekalipun
  const zlib = require('node:zlib');
  const has = (b) => { // cari di byte mentah dan di semua stream yang bisa di-inflate, termasuk bentuk hex
    const s = b.toString('latin1');
    let all = s;
    for (const m of s.matchAll(/stream\r?\n/g)) {
      try { all += zlib.inflateSync(Buffer.from(s.slice(m.index + m[0].length, s.indexOf('endstream', m.index)), 'latin1')).toString('latin1'); } catch { /* bukan flate */ }
    }
    return all.toLowerCase().includes('rahasia') || all.toLowerCase().includes(Buffer.from('RAHASIA').toString('hex'));
  };
  assert.ok(has(f.buf), 'sanity: hex teks ada di file asli');
  assert.ok(!has(Buffer.from(r.bytes)), 'teks rahasia tidak boleh tersisa di file');
  const { PDFName } = require('pdf-lib'), rp = (await PDFDocument.load(r.bytes)).getPages();
  const fonts = rp[0].node.Resources().lookup(PDFName.of('Font'));
  assert.equal(fonts ? fonts.keys().length : 0, 0, 'halaman ditandai tidak boleh punya font');
  assert.ok(rp[1].node.Resources().lookup(PDFName.of('Font')), 'halaman lain tidak disentuh');
  const fsp = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rt-'));
  try {
    await fsp.writeFile(path.join(dir, 'o.pdf'), r.bytes);
    const { out } = await gsRun(['-sDEVICE=txtwrite', '-sOutputFile=-', path.join(dir, 'o.pdf')]);
    assert.ok(!out.includes('RAHASIA') && out.includes('HALAMANLAIN'));  } finally {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
});

test('redact: input tidak valid ditolak', async () => {
  const f = await makePdf(2), o = defaults(T.redact), run = (boxes) => T.redact.run([f], { ...o, boxes: typeof boxes === 'string' ? boxes : JSON.stringify(boxes) });
  await assert.rejects(run({}), /minimal satu/);
  await assert.rejects(run('{bukan json'), /tidak valid/);
  await assert.rejects(run({ 3: [[0, 0, 0.5, 0.5]] }), /di luar/);
  await assert.rejects(run({ 1: [[0.5, 0, 0.2, 0.5]] }), /tidak valid/);
  await assert.rejects(run({ 1: [[0, 0, 2, 0.5]] }), /tidak valid/);
  await assert.rejects(T.redact.run([f], { ...o, dpi: '1', boxes: '{"1":[[0,0,0.5,0.5]]}' }), /tidak dikenal/);
});

test('batal: OCR dihentikan di tengah jalan, progres dilaporkan, proses anak mati', async () => {
  const runctx = require('./runctx');
  const msgs = [];
  runctx.begin((t) => msgs.push(t));
  const { StandardFonts } = require('pdf-lib');
  const d = await PDFDocument.create(), font = await d.embedFont(StandardFonts.Helvetica);
  for (let p = 0; p < 20; p++) { // halaman padat teks supaya OCR cukup lama untuk dibatalkan
    const pg = d.addPage([595, 842]);
    for (let l = 0; l < 50; l++) pg.drawText('Laporan keuangan tahunan perusahaan nomor ' + (p * 50 + l), { x: 40, y: 800 - l * 15, size: 11, font });
  }
  const f = { name: 'padat.pdf', buf: Buffer.from(await d.save()) };
  const t0 = Date.now();
  const job = T.ocr.run([f], { lang: 'eng' });
  setTimeout(() => runctx.cancel(), 2500);
  await assert.rejects(job);
  assert.ok(Date.now() - t0 < 20000, 'harus berhenti cepat');
  assert.ok(msgs.length > 0, `progres: ${msgs}`);
  await new Promise((r) => setTimeout(r, 500));
  const { execSync } = require('node:child_process');
  const left = execSync('tasklist /FI "IMAGENAME eq tesseract.exe" /NH').toString();
  assert.ok(!/tesseract\.exe/i.test(left), 'tesseract.exe tidak boleh tersisa');
  runctx.begin(); // pulihkan untuk tes berikutnya
  await assert.rejects(T.unlock.run([{ name: 'x.pdf', buf: Buffer.from('x') }], { password: '' }), /gagal|butuh|rusak/); // spawn normal lagi
});

test('office2pdf: dokumen nyata docx, xlsx, pptx sekaligus; file rusak ditolak dengan nama file', async () => {
  const office = require('./office');
  const exe = office.detect();
  if (!exe) return;
  const fsp = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
  office.configure({ soffice: exe, profile: path.join(os.tmpdir(), 'zerotrustpdf-test-lo') });
  const files = await Promise.all(['a.docx', 'b.xlsx', 'c.pptx'].map(async (n) => ({ name: n, buf: await fsp.readFile(path.join(__dirname, 'fixtures', n)) })));
  const out = await T.office2pdf.run(files);
  assert.deepEqual(out.map((r) => r.name), ['a.pdf', 'b.pdf', 'c.pdf']);
  assert.deepEqual(await Promise.all(out.map((r) => count(r.bytes))), [1, 1, 2]);
  await assert.rejects(T.office2pdf.run([{ name: 'rusak.docx', buf: Buffer.concat([Buffer.from('PK'), Buffer.alloc(200, 7)]) }]), /rusak\.docx/);
});

test('ocr: scan JPEG berkualitas rendah dengan teks Indonesia terbaca (>= 90% kata)', async () => {
  const fsp = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
  const { StandardFonts } = require('pdf-lib');
  const { gsRun } = require('./gs');
  const lines = ['Rapat koordinasi proyek pengembangan sistem informasi', 'dilaksanakan pada hari Senin tanggal 14 Oktober 2024 di Jakarta.', 'Peserta membahas anggaran, jadwal pekerjaan, serta pembagian tugas', 'antar tim pelaksana. Hasil rapat disampaikan kepada seluruh pihak.'];
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'acc-'));
  try {
    const d = await PDFDocument.create(), font = await d.embedFont(StandardFonts.TimesRoman);
    const p = d.addPage([595, 250]);
    lines.forEach((l, i) => p.drawText(l, { x: 40, y: 210 - i * 28, size: 14, font }));
    await fsp.writeFile(path.join(dir, 's.pdf'), await d.save());
    await gsRun(['-sDEVICE=jpeg', '-dJPEGQ=50', '-r150', `-sOutputFile=${path.join(dir, 's.jpg')}`, path.join(dir, 's.pdf')]);
    const scan = await PDFDocument.create(), img = await scan.embedJpg(await fsp.readFile(path.join(dir, 's.jpg')));
    scan.addPage([595, 250]).drawImage(img, { x: 0, y: 0, width: 595, height: 250 });
    const [r] = await T.ocr.run([{ name: 's.pdf', buf: Buffer.from(await scan.save()) }], { lang: 'ind+eng' });
    await fsp.writeFile(path.join(dir, 'o.pdf'), r.bytes);
    const got = (await gsRun(['-sDEVICE=txtwrite', '-sOutputFile=-', path.join(dir, 'o.pdf')])).out.toLowerCase();
    const want = lines.join(' ').toLowerCase().split(/\s+/);
    const hit = want.filter((w) => got.includes(w.replace(/[.,]/g, ''))).length;
    assert.ok(hit / want.length >= 0.9, `${hit}/${want.length} kata terbaca`);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
});

// Hitung piksel gelap (<200) di dalam / di luar kotak [x0,y0,x1,y1] (pecahan dari kiri-atas), margin m.
async function darkIn(bytes, box, m = 0.02) {
  const g = await gray(bytes);
  let inside = 0, outside = 0;
  for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
    if (g.px((x + 0.5) / g.w, (y + 0.5) / g.h) >= 200) continue;
    const u = (x + 0.5) / g.w, v = (y + 0.5) / g.h;
    if (u >= box[0] - m && u <= box[2] + m && v >= box[1] - m && v <= box[3] + m) inside++; else outside++;
  }
  return { inside, outside };
}

test('edit: kotak, sorotan, coretan, teks, dan gambar muncul tepat di posisi tampil untuk semua rotasi', async () => {
  const { degrees } = require('pdf-lib');
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const cases = {
    rect: { it: { t: 'rect', x: 0.1, y: 0.1, w: 0.3, h: 0.15, color: '#000000', width: 2, fill: true }, box: [0.1, 0.1, 0.4, 0.25] },
    hl: { it: { t: 'hl', x: 0.5, y: 0.6, w: 0.4, h: 0.1, color: '#000000' }, box: [0.5, 0.6, 0.9, 0.7] },
    draw: { it: { t: 'draw', pts: [[0.1, 0.8], [0.4, 0.85], [0.7, 0.8]], color: '#000000', width: 3 }, box: [0.1, 0.78, 0.7, 0.87] },
    img: { it: { t: 'img', x: 0.55, y: 0.1, w: 0.3, h: 0.2, data: png }, box: [0.55, 0.1, 0.85, 0.3] },
  };
  for (const R of [0, 90, 180, 270]) {
    for (const [name, c] of Object.entries(cases)) {
      const d = await PDFDocument.create(), p = d.addPage([200, 300]);
      p.setRotation(degrees(R));
      const [r] = await T.edit.run([{ name: 'e.pdf', buf: Buffer.from(await d.save()) }], { items: JSON.stringify({ 1: [c.it] }) });
      const { inside, outside } = await darkIn(r.bytes, c.box);
      assert.ok(inside > 20, `${name} R=${R}: ada isi di dalam kotak (${inside})`);
      assert.equal(outside, 0, `${name} R=${R}: tidak ada isi di luar kotak (${outside})`);
    }
    // teks: tegak di posisi tampil (kotak kira-kira: lebar teks, tinggi baris)
    const d = await PDFDocument.create(), p = d.addPage([300, 200]);
    p.setRotation(degrees(R));
    const it = { t: 'text', x: 0.1, y: 0.2, text: 'HALO', size: 30, color: '#000000' };
    const [r] = await T.edit.run([{ name: 'e.pdf', buf: Buffer.from(await d.save()) }], { items: JSON.stringify({ 1: [it] }) });
    const g = await gray(r.bytes), dispW = R % 180 ? 200 : 300, dispH = R % 180 ? 300 : 200;
    const wFrac = (30 * 0.75 * 4) / dispW, hFrac = (30 * 1.2) / dispH; // perkiraan kasar
    const { inside, outside } = await darkIn(r.bytes, [0.1, 0.2, 0.1 + wFrac * 1.2, 0.2 + hFrac], 0.03);
    assert.ok(inside > 30 && outside === 0, `teks R=${R}: dalam=${inside} luar=${outside} (${g.w}x${g.h})`);
  }
});

test('edit: teks tebal, banyak baris, halaman terpilih saja; input tidak valid ditolak', async () => {
  const f = await makePdf(3);
  const run = (items, extra = {}) => T.edit.run([f], { ...defaults(T.edit), items: typeof items === 'string' ? items : JSON.stringify(items), ...extra });
  const [r] = await run({ 2: [{ t: 'text', x: 0.1, y: 0.1, text: 'Baris 1\nBaris 2', size: 12, color: '#112233', bold: true }] });
  assert.equal(r.name, 'doc3_edited.pdf');
  assert.deepEqual((await PDFDocument.load(r.bytes)).getPages().map((p) => Boolean(p.node.Contents())), [false, true, false]);
  await assert.rejects(run({}), /minimal satu/);
  await assert.rejects(run('{rusak'), /tidak valid/);
  await assert.rejects(run({ 4: [{ t: 'rect', x: 0, y: 0, w: 0.1, h: 0.1, color: '#000000', width: 1 }] }), /di luar/);
  await assert.rejects(run({ 1: [{ t: 'rect', x: 0, y: 0, w: 0.1, h: 0.1, color: 'merah', width: 1 }] }), /tidak valid/);
  await assert.rejects(run({ 1: [{ t: 'zzz' }] }), /tidak valid/);
  await assert.rejects(run({ 1: [{ t: 'draw', pts: [[0, 0]], color: '#000000', width: 2 }] }), /tidak valid/);
  await assert.rejects(run({ 1: [{ t: 'img', x: 0, y: 0, w: 0.1, h: 0.1, data: 'data:image/png;base64,AAAA' }] }), /tidak valid/);
  await assert.rejects(run({ 1: [{ t: 'text', x: 0, y: 0, text: '日本語', size: 12, color: '#000000' }] }), /non-Latin/);
  await assert.rejects(run({ 1: [{ t: 'text', x: 0, y: 0, text: 'x', size: 1000, color: '#000000' }] }), /tidak valid/);
});

test('edit: teks pengganti menutup teks asli dengan kotak latar (cover), cover tidak valid ditolak', async () => {
  const d = await PDFDocument.create(), p = d.addPage([200, 100]);
  p.drawText('ASLI ASLI', { x: 20, y: 50, size: 20 });
  const f = { name: 'c.pdf', buf: Buffer.from(await d.save()) };
  const cover = { x: 0.05, y: 0.2, w: 0.9, h: 0.5, color: '#ffffff' };
  const it = { t: 'text', x: 0.1, y: 0.3, text: '', size: 10, color: '#000000', cover };
  const before = await darkIn(f.buf, [0.05, 0.2, 0.95, 0.7]);
  const [r] = await T.edit.run([f], { items: JSON.stringify({ 1: [it] }) });
  const after = await darkIn(r.bytes, [0.05, 0.2, 0.95, 0.7]);
  assert.ok(before.inside > 50 && after.inside === 0, `sebelum=${before.inside} sesudah=${after.inside}`);
  await assert.rejects(T.edit.run([f], { items: JSON.stringify({ 1: [{ ...it, cover: { ...cover, color: 'putih' } }] }) }), /tidak valid/);
});

test('edit: pilihan font (sans/serif/mono, tebal, miring) disematkan; font tidak dikenal ditolak', async () => {
  const f = await makePdf(1);
  const run = (it) => T.edit.run([f], { ...defaults(T.edit), items: JSON.stringify({ 1: [{ t: 'text', x: 0.1, y: 0.1, text: 'Halo', size: 14, color: '#000000', ...it }] }) });
  const { PDFName } = require('pdf-lib');
  const names = async (it) => { const [r] = await run(it), d = await PDFDocument.load(r.bytes); return d.context.enumerateIndirectObjects().map(([, o]) => o.get?.(PDFName.of('BaseFont'))?.toString()).filter(Boolean); };
  assert.ok((await names({ font: 'serif', bold: true, italic: true })).some((n) => /Times-BoldItalic/.test(n)));
  assert.ok((await names({ font: 'mono' })).some((n) => /Courier/.test(n)));
  await assert.rejects(run({ font: 'comic' }), /tidak valid/);
});
