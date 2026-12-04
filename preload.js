const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Drag & drop ditangani di sini: File asli tidak bisa melewati contextBridge, dan path-nya
// hanya bisa dibaca lewat webUtils di preload. Halaman cukup mendaftarkan callback.
let onDrop = null; // { accept, cb }
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  if (!onDrop) return;
  const { accept, cb } = onDrop;
  const paths = [...e.dataTransfer.files].map((f) => webUtils.getPathForFile(f)).filter(Boolean);
  cb(await ipcRenderer.invoke('drop', paths, accept));
});

let onProgress = null;
ipcRenderer.on('progress', (_, text) => onProgress?.(text));

contextBridge.exposeInMainWorld('api', {
  cancel: () => ipcRenderer.invoke('cancel'),
  onProgress: (cb) => { onProgress = cb; },
  tools: () => ipcRenderer.invoke('tools'),
  pick: (accept, multi) => ipcRenderer.invoke('pick', accept, multi),
  onDrop: (accept, cb) => { onDrop = { accept, cb }; },
  office: () => ipcRenderer.invoke('office'),
  pickOffice: () => ipcRenderer.invoke('pickOffice'),
  pickDir: () => ipcRenderer.invoke('pickDir'),
  read: (p) => ipcRenderer.invoke('read', p),
  pages: (spec, total) => ipcRenderer.invoke('pages', spec, total),
  reveal: (p) => ipcRenderer.invoke('reveal', p),
  run: (id, paths, opts, out) => ipcRenderer.invoke('run', id, paths, opts, out),
});
