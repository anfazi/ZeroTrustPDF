// OCR PDF: Ghostscript render halaman -> JPEG, Tesseract bikin PDF per halaman (gambar + teks tak terlihat),
// qpdf menggabungkan. Tanpa Electron, jadi bisa dites langsung.
const { spawn } = require('./runctx');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gsRun, fail } = require('./gs');
const { qpdfRun } = require('./qpdf');
const runctx = require('./runctx');

const dirs = [process.resourcesPath && path.join(process.resourcesPath, 'bin'), path.join(__dirname, 'resources', 'bin')].filter(Boolean);
const root = () => {
  const p = dirs.map((d) => path.join(d, 'win', 'tesseract')).find((x) => fs.existsSync(path.join(x, 'tesseract.exe')));
  if (!p) throw new Error('Tesseract tidak ditemukan (resources/bin/win/tesseract)');
  return p;
};

function tess(img, outBase, lang, timeout) {
  const r = root();
  return new Promise((resolve, reject) => {
    const p = spawn(path.join(r, 'tesseract.exe'), [img, outBase, '-l', lang, 'pdf'], {
      windowsHide: true, env: { ...process.env, TESSDATA_PREFIX: path.join(r, 'tessdata'), OMP_THREAD_LIMIT: '1' },
    });
    let err = '';
    const t = setTimeout(() => { p.kill(); reject(new Error('Tesseract terlalu lama, dibatalkan')); }, timeout);
    p.stderr.on('data', (d) => { err += d; });
    p.stdout.resume();
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (c) => { clearTimeout(t); if (c === 0) resolve(); else reject(new Error(`Tesseract gagal: ${err.trim().split('\n').pop()}`)); });
  });
}

const LANGS = ['ind+eng', 'ind', 'eng'];

async function ocrPdf(buf, lang) {
  if (!LANGS.includes(lang)) throw new Error('Bahasa OCR tidak dikenal');
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'zerotrustpdf-'));
  try {
    const inp = path.join(dir, 'in.pdf');
    await fs.promises.writeFile(inp, buf);
    runctx.progress('Merender halaman…');
    const { code, out } = await gsRun(['-sDEVICE=jpeg', '-dJPEGQ=80', '-r300', '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4', `-sOutputFile=${path.join(dir, 'p-%04d.jpg')}`, inp]);
    if (code !== 0) throw fail(out);
    const imgs = (await fs.promises.readdir(dir)).filter((f) => f.endsWith('.jpg')).sort();
    if (!imgs.length) throw new Error('PDF tidak punya halaman');
    // Beberapa halaman sekaligus; tiap proses Tesseract dibatasi 1 thread (OMP_THREAD_LIMIT).
    let next = 0, done = 0;
    const worker = async () => {
      while (next < imgs.length && !runctx.cancelled()) {
        const f = imgs[next++];
        await tess(path.join(dir, f), path.join(dir, f.replace('.jpg', '')), lang, 600000);
        runctx.progress(`OCR halaman ${++done} dari ${imgs.length}`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, Math.max(1, os.cpus().length - 1), imgs.length) }, worker));
    if (runctx.cancelled()) throw new Error('Dibatalkan');
    runctx.progress('Menggabungkan halaman…');
    const outp = path.join(dir, 'out.pdf');
    await qpdfRun(['--empty', '--pages', ...imgs.map((f) => path.join(dir, f.replace('.jpg', '.pdf'))), '--', outp]);
    return await fs.promises.readFile(outp);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

module.exports = { ocrPdf };
