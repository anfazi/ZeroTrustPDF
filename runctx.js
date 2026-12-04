// Konteks satu proses kerja: semua program eksternal dijalankan lewat sini supaya bisa dibatalkan
// (seluruh pohon proses dimatikan, penting untuk LibreOffice yang punya proses anak) dan bisa melaporkan progres.
// Tanpa Electron, jadi bisa dites langsung. Satu pekerjaan sekaligus (UI mengunci tombol selama berjalan).
const { spawn } = require('node:child_process');

let cancelled = false;
let report = () => {};
const procs = new Set();

function killTree(p) {
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
  else p.kill('SIGKILL');
}

module.exports = {
  begin(onProgress) { cancelled = false; report = onProgress || (() => {}); },
  cancel() { cancelled = true; procs.forEach(killTree); },
  cancelled: () => cancelled,
  progress: (text) => report(text),
  spawn(cmd, args, opts) {
    if (cancelled) throw new Error('Dibatalkan');
    const p = spawn(cmd, args, opts);
    procs.add(p);
    p.on('close', () => procs.delete(p));
    return p;
  },
};
