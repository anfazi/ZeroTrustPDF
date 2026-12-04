// Office -> PDF lewat LibreOffice (tidak dibundel: pengguna menunjuk soffice.exe, atau auto-detect).
// Tanpa Electron, jadi bisa dites langsung. main.js mengatur path dan folder profil lewat configure().
const { spawn } = require('./runctx');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const OFFICE_EXT = /\.(docx?|xlsx?|pptx?|od[tsp]|rtf|txt|csv)$/i;
const cfg = { soffice: null, profile: path.join(os.tmpdir(), 'zerotrustpdf-lo-profile') };
const configure = (c) => Object.assign(cfg, c);

const detect = () => ['ProgramFiles', 'ProgramFiles(x86)']
  .map((k) => process.env[k] && path.join(process.env[k], 'LibreOffice', 'program', 'soffice.exe'))
  .find((p) => p && fs.existsSync(p)) || null;

// Valid kalau berupa soffice.exe yang ada.
const valid = (p) => typeof p === 'string' && /(^|[\\/])soffice\.exe$/i.test(p) && fs.existsSync(p);

let queue = Promise.resolve(); // LibreOffice satu per satu: profil yang sama tidak boleh dipakai dua proses
const enqueue = (fn) => { const r = queue.then(fn, fn); queue = r.catch(() => {}); return r; };

function convert(buf, name, timeout = 300000) {
  return enqueue(async () => {
    const exe = valid(cfg.soffice) ? cfg.soffice : null;
    if (!exe) throw new Error('LibreOffice belum diatur: pilih soffice.exe di kartu LibreOffice');
    if (!OFFICE_EXT.test(name)) throw new Error('Tipe file tidak didukung');
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'zerotrustpdf-'));
    const inp = path.join(dir, `in${path.extname(name).toLowerCase()}`);
    try {
      await fs.promises.writeFile(inp, buf);
      await new Promise((resolve, reject) => {
        const p = spawn(exe, ['--headless', '--norestore', '--nologo', `-env:UserInstallation=${pathToFileURL(cfg.profile).href}`,
          '--convert-to', 'pdf', '--outdir', dir, inp], { windowsHide: true, stdio: 'ignore' });
        const t = setTimeout(() => { p.kill(); reject(new Error('LibreOffice terlalu lama, dibatalkan')); }, timeout);
        p.on('error', (e) => { clearTimeout(t); reject(e); });
        p.on('close', () => { clearTimeout(t); resolve(); });
      });
      const out = path.join(dir, 'in.pdf');
      if (!fs.existsSync(out)) throw new Error('LibreOffice gagal mengonversi file (rusak, terkunci password, atau format tidak didukung)');
      return await fs.promises.readFile(out);
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    }
  });
}

module.exports = { configure, detect, valid, convert, OFFICE_EXT };
