// Pemanggil qpdf (program eksternal). Tanpa Electron, jadi bisa dites langsung.
// Argumen (termasuk password) dikirim lewat stdin sebagai argument-file "@-": tidak terlihat di daftar proses
// dan tidak ada masalah kutip/spasi. Konsekuensi: password tidak boleh memuat baris baru.
const { spawn } = require('./runctx');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EXE = process.platform === 'win32' ? 'qpdf.exe' : 'qpdf';
// Saat di-package: <resources>/bin/...; saat development: folder proyek.
const dirs = [process.resourcesPath && path.join(process.resourcesPath, 'bin'), path.join(__dirname, 'resources', 'bin')].filter(Boolean);
const bin = () => {
  const p = dirs.map((d) => path.join(d, 'win', 'qpdf', EXE)).find((x) => fs.existsSync(x));
  if (!p) throw new Error('qpdf tidak ditemukan (resources/bin/win/qpdf)');
  return p;
};

// args: array argumen qpdf tanpa file input/output. in/out: Buffer masuk, Buffer keluar.
async function qpdf(buf, args, { timeout = 120000 } = {}) {
  if (args.some((a) => /[\r\n]/.test(a))) throw new Error('Password tidak boleh memuat baris baru');
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'zerotrustpdf-'));
  const inp = path.join(dir, 'in.pdf'), outp = path.join(dir, 'out.pdf');
  try {
    await fs.promises.writeFile(inp, buf);
    const { code, err } = await new Promise((resolve, reject) => {
      const p = spawn(bin(), ['@-'], { windowsHide: true });
      let err = '';
      const t = setTimeout(() => { p.kill(); reject(new Error('qpdf terlalu lama, dibatalkan')); }, timeout);
      p.stderr.on('data', (d) => { err += d; });
      p.stdout.resume();
      p.on('error', (e) => { clearTimeout(t); reject(e); });
      p.on('close', (c) => { clearTimeout(t); resolve({ code: c, err }); });
      p.stdin.on('error', () => {});
      p.stdin.end([...args, inp, outp].join('\n') + '\n');
    });
    // 0 = ok, 3 = ok dengan peringatan (file tetap dibuat), selain itu gagal.
    if (code !== 0 && code !== 3) {
      const e = new Error(/invalid password/i.test(err) ? 'Password salah' : 'qpdf gagal memproses file');
      e.wrongPassword = /invalid password/i.test(err);
      e.detail = err.replace(/\r/g, '').split('\n').filter(Boolean).slice(-1).join(' ').split(dir + path.sep).join('');
      throw e;
    }
    return { bytes: await fs.promises.readFile(outp), warnings: code === 3 };
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); // Windows kadang masih menahan file sesaat
  }
}

// Versi mentah: args sudah lengkap (termasuk path). Melempar kalau gagal (kode selain 0/3).
async function qpdfRun(args, timeout = 300000) {
  const { code, err } = await new Promise((resolve, reject) => {
    const p = spawn(bin(), ['@-'], { windowsHide: true });
    let err = '';
    const t = setTimeout(() => { p.kill(); reject(new Error('qpdf terlalu lama, dibatalkan')); }, timeout);
    p.stderr.on('data', (d) => { err += d; });
    p.stdout.resume();
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (c) => { clearTimeout(t); resolve({ code: c, err }); });
    p.stdin.on('error', () => {});
    p.stdin.end(`${args.join('\n')}\n`);
  });
  if (code !== 0 && code !== 3) throw new Error(`qpdf gagal: ${err.split('\n').filter(Boolean).slice(-1)[0]}`);
}

module.exports = { qpdf, qpdfRun };
