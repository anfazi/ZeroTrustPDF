// Pemanggil Ghostscript (program eksternal, AGPL: dipanggil sebagai proses terpisah, tidak di-link).
// Tanpa Electron, jadi bisa dites langsung. Argumen berupa array, tanpa shell.
const { spawn } = require('./runctx');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Saat di-package: <resources>/bin/...; saat development: folder proyek.
const dirs = [process.resourcesPath && path.join(process.resourcesPath, 'bin'), path.join(__dirname, 'resources', 'bin')].filter(Boolean);
const root = () => {
  const p = dirs.map((d) => path.join(d, 'win', 'gs')).find((x) => fs.existsSync(path.join(x, 'bin', 'gswin64c.exe')));
  if (!p) throw new Error('Ghostscript tidak ditemukan (resources/bin/win/gs)');
  return p;
};

// Jalankan Ghostscript dengan argumen tambahan; kembalikan { code, out }.
function gsRun(args, timeout = 300000) {
  const r = root();
  const full = [`-I${path.join(r, 'lib')};${path.join(r, 'Resource', 'Init')};${path.join(r, 'Resource', 'Font')};${path.join(r, 'iccprofiles')}`,
    '-dNOPAUSE', '-dBATCH', '-dQUIET', '-dSAFER', ...args];
  return new Promise((resolve, reject) => {
    const p = spawn(path.join(r, 'bin', 'gswin64c.exe'), full, { windowsHide: true, env: { ...process.env, GS_LIB: '' } });
    let out = '';
    const t = setTimeout(() => { p.kill(); reject(new Error('Ghostscript terlalu lama, dibatalkan')); }, timeout);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (c) => { clearTimeout(t); resolve({ code: c, out }); });
  });
}

const fail = (out) => new Error(/password/i.test(out)
  ? 'PDF terkunci password, buka dulu dengan Unlock'
  : 'Ghostscript gagal memproses file (rusak?). Coba Repair dulu');

// preset: screen (72 dpi), ebook (150 dpi), printer (300 dpi).
async function gsPdf(buf, preset) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'zerotrustpdf-'));
  const inp = path.join(dir, 'in.pdf'), outp = path.join(dir, 'out.pdf');
  try {
    await fs.promises.writeFile(inp, buf);
    const { code, out } = await gsRun(['-sDEVICE=pdfwrite', '-dCompatibilityLevel=1.5', `-dPDFSETTINGS=/${preset}`, `-sOutputFile=${outp}`, inp]);
    if (code !== 0) throw fail(out);
    return await fs.promises.readFile(outp);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); // Windows kadang masih menahan file sesaat
  }
}

// PDF/A-1b/2b/3b. Fitur yang melanggar standar (mis. transparansi di PDF/A-1) dibuang, bukan membuat gagal.
async function gsPdfa(buf, level) {
  const r = root();
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'zerotrustpdf-'));
  const inp = path.join(dir, 'in.pdf'), outp = path.join(dir, 'out.pdf'), def = path.join(dir, 'PDFA_def.ps');
  try {
    await fs.promises.writeFile(inp, buf);
    const icc = path.join(r, 'iccprofiles', 'srgb.icc').split(path.sep).join('/');
    const ps = (await fs.promises.readFile(path.join(r, 'lib', 'PDFA_def.ps'), 'utf8')).replace('/ICCProfile (srgb.icc)', `/ICCProfile (${icc})`);
    await fs.promises.writeFile(def, ps);
    const { code, out } = await gsRun([`--permit-file-read=${icc}`, '-sDEVICE=pdfwrite', `-dPDFA=${level}`, '-dPDFACompatibilityPolicy=1',
      '-sColorConversionStrategy=RGB', '-sProcessColorModel=DeviceRGB', `-sOutputFile=${outp}`, def, inp]);
    if (code !== 0) throw fail(out);
    return await fs.promises.readFile(outp);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

// Halaman terpilih (mis. "1,3,5") jadi JPG; hasil berurutan sesuai daftar.
async function gsJpg(buf, pageList, dpi, quality) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'zerotrustpdf-'));
  try {
    const inp = path.join(dir, 'in.pdf');
    await fs.promises.writeFile(inp, buf);
    const { code, out } = await gsRun(['-sDEVICE=jpeg', `-dJPEGQ=${quality}`, `-r${dpi}`, '-dUseCropBox', '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4',
      `-sPageList=${pageList}`, `-sOutputFile=${path.join(dir, 'p-%05d.jpg')}`, inp]);
    if (code !== 0) throw fail(out);
    const files = (await fs.promises.readdir(dir)).filter((f) => f.endsWith('.jpg')).sort();
    if (!files.length) throw new Error('Tidak ada halaman yang dihasilkan');
    return await Promise.all(files.map((f) => fs.promises.readFile(path.join(dir, f))));
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

module.exports = { gsPdf, gsPdfa, gsJpg, gsRun, fail };
