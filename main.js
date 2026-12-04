const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const fsSync = require('node:fs');
const { tools, renamed, pages } = require('./tools');
const office = require('./office');
const runctx = require('./runctx');

// Renderer tidak punya akses file sendiri: hanya path dari dialog/drop yang boleh dibaca,
// hanya folder dari dialog yang boleh ditulis, dan hanya hasil kita sendiri yang boleh dibuka di Explorer.
const allowed = new Set();
const allowedDirs = new Set();
const saved = new Set();

const extOk = (accept) => (accept === 'image' ? /\.(jpe?g|png)$/i : accept === 'office' ? office.OFFICE_EXT : /\.pdf$/i);
const FILTERS = {
  image: [{ name: 'Gambar', extensions: ['jpg', 'jpeg', 'png'] }],
  office: [{ name: 'Dokumen Office', extensions: ['docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'odt', 'ods', 'odp', 'rtf', 'txt', 'csv'] }],
  pdf: [{ name: 'PDF', extensions: ['pdf'] }],
};

// Pengaturan: hanya path soffice.exe, dipilih lewat dialog (renderer tidak bisa mengisinya sendiri).
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const loadSettings = () => { try { return JSON.parse(fsSync.readFileSync(settingsFile(), 'utf8')); } catch { return {}; } };
function officePath() {
  const p = loadSettings().soffice;
  return office.valid(p) ? p : office.detect();
}
ipcMain.handle('office', () => officePath());
ipcMain.handle('pickOffice', async () => {
  const r = await dialog.showOpenDialog({ title: 'Pilih soffice.exe (LibreOffice)', properties: ['openFile'], filters: [{ name: 'soffice.exe', extensions: ['exe'] }] });
  const p = r.filePaths[0];
  if (!p) return officePath();
  if (!office.valid(p)) return { error: 'File yang dipilih bukan soffice.exe' };
  fsSync.writeFileSync(settingsFile(), JSON.stringify({ ...loadSettings(), soffice: p }));
  return p;
});

ipcMain.handle('tools', () => tools.map(({ run, ...meta }) => meta));

ipcMain.handle('pick', async (_, accept, multi) => {
  const filters = FILTERS[accept] || FILTERS.pdf;
  const r = await dialog.showOpenDialog({ properties: multi ? ['openFile', 'multiSelections'] : ['openFile'], filters });
  r.filePaths.forEach((p) => allowed.add(p));
  return r.filePaths;
});

// Dipanggil preload dengan path dari file yang benar-benar di-drop pengguna.
ipcMain.handle('drop', (_, paths, accept) => {
  const ok = (Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && extOk(accept).test(p));
  ok.forEach((p) => allowed.add(p));
  return ok;
});

ipcMain.handle('pickDir', async () => {
  const r = await dialog.showOpenDialog({ title: 'Simpan hasil ke folder', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled) return null;
  allowedDirs.add(r.filePaths[0]);
  return r.filePaths[0];
});

ipcMain.handle('read', (_, p) => {
  if (!allowed.has(p)) throw new Error('File tidak valid');
  return fs.readFile(p);
});

// Validasi rentang halaman dengan aturan yang sama dengan tool, untuk preview dan pesan error langsung.
ipcMain.handle('pages', (_, spec, total) => {
  try {
    return { ok: true, idx: pages(String(spec ?? ''), Number(total)) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('reveal', (_, p) => {
  if (saved.has(p)) shell.showItemInFolder(p);
});

// Tulis tanpa menimpa: kalau nama sudah ada, jadi "nama (1).pdf".
async function writeUnique(dir, name, bytes) {
  const ext = path.extname(name), stem = path.basename(name, ext);
  for (let i = 0; ; i++) {
    const p = path.join(dir, i ? `${stem} (${i})${ext}` : name);
    try {
      await fs.writeFile(p, bytes, { flag: 'wx' });
      return p;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
}

// out = { name, dir }: nama hasil dan folder tujuan pilihan pengguna (dir kosong = folder file pertama).
ipcMain.handle('cancel', () => runctx.cancel());

ipcMain.handle('run', async (ev, id, paths, opts, out = {}) => {
  runctx.begin((t) => { if (!ev.sender.isDestroyed()) ev.sender.send('progress', t); });
  try {
    const tool = tools.find((t) => t.id === id);
    if (!tool) throw new Error('Tool tidak dikenal');
    if (!Array.isArray(paths) || !paths.length || !paths.every((p) => allowed.has(p))) throw new Error('File tidak valid, pilih ulang');
    if (out.dir && !allowedDirs.has(out.dir)) throw new Error('Folder tujuan tidak valid, pilih ulang');
    if (tool.needsOffice) office.configure({ soffice: officePath(), profile: path.join(app.getPath('userData'), 'lo-profile') });
    const dir = out.dir || path.dirname(paths[0]);
    const files = await Promise.all(paths.map(async (p) => ({ name: path.basename(p), buf: await fs.readFile(p) })));
    const results = renamed(await tool.run(files, opts), out.name);
    const paths2 = [];
    for (const r of results) paths2.push(await writeUnique(dir, r.name, r.bytes));
    paths2.forEach((p) => saved.add(p));
    return { ok: true, saved: paths2, note: results.map((r) => r.note).filter(Boolean).join(' ') };
  } catch (e) {
    return { ok: false, error: runctx.cancelled() ? 'Dibatalkan' : e.message };
  }
});

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 1100, height: 760, minWidth: 760, minHeight: 520,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.setMenu(null);
  win.loadFile('renderer/index.html');
});
app.on('window-all-closed', () => app.quit());
