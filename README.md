# ZeroTrustPDF

Alat PDF yang berjalan 100% offline di desktop (Electron). File tidak pernah keluar dari komputer.

## Cara menjalankan

**Prasyarat:** Windows 10/11 dan [Node.js](https://nodejs.org) 20 atau lebih baru (cek dengan `node -v`). Tidak ada program lain yang perlu dipasang untuk fitur Fase 1.

1. Buka PowerShell di folder proyek ini.
2. Pasang dependency (sekali saja, butuh internet; Electron sekitar 100 MB):

   ```powershell
   npm install
   ```

3. Jalankan aplikasi:

   ```powershell
   npm start
   ```

4. Pakai: pilih tool di panel kiri, pilih file, isi opsi (kalau ada), atur nama dan folder hasil, lalu klik tombol aksi (mis. **Gabungkan PDF**). Setelah `npm install`, aplikasi berjalan sepenuhnya offline.

Tes logika PDF (tanpa membuka aplikasi):

```powershell
npm test
```

**Kalau bermasalah**

| Gejala | Penyebab / solusi |
|---|---|
| `npm install` gagal saat mengunduh Electron | Koneksi atau proxy. Ulangi, atau hapus `node_modules` lalu `npm install` lagi. |
| `npm start` tidak membuka jendela | Pastikan `npm install` selesai tanpa error, lalu jalankan lagi. |
| Pesan "PDF terkunci password" | Pakai tab **Unlock PDF**. |
| Watermark gagal untuk teks non-Latin | Batasan font bawaan PDF, lihat bagian Batasan. |

## Cara pakai di aplikasi

- **Pilih file:** seret ke jendela atau klik area drop. Di Merge dan JPG to PDF urutan bisa diatur dengan ↑ ↓.
- **Preview:** PDF yang dipilih tampil sebagai thumbnail per halaman (dirender lokal dengan `pdf.js`). Klik thumbnail untuk memperbesar, lalu `←` `→` pindah halaman, `Esc` menutup.
- **Nama hasil:** kolom "Nama file hasil" sudah terisi otomatis (mis. `laporan_merged`) dan bisa diubah. Split menghasilkan `nama_1.pdf`, `nama_2.pdf`, dst.
- **Folder tujuan:** bawaannya sama dengan folder file pertama; tombol "Ubah…" untuk memilih folder lain.
- Aplikasi tidak pernah menimpa file: kalau nama sudah ada, jadi `nama (1).pdf`.

## Status fitur

**Umum:** proses yang memanggil program eksternal (Ghostscript, OCR, LibreOffice) menampilkan progres dan bisa dibatalkan dengan tombol **Batal**. PDF berpassword tetap bisa dipratinjau setelah password diisi di kartu kunci. Office to PDF bisa memproses banyak file sekaligus.

**Fase 1 (sudah ada, murni JS lewat `pdf-lib`)**

| Fitur | Catatan |
|---|---|
| Merge PDF | Urutan bisa diatur dengan tombol ↑ ↓ |
| Split PDF | Kosong = per halaman, atau rentang `1-3,4-6`. Pratinjau: tiap halaman diberi label dan warna sesuai file hasilnya |
| Organize PDF | Urut ulang / hapus halaman, mis. `3,1,2`. Pratinjau: thumbnail langsung tersusun ulang, halaman yang dihapus diredupkan |
| Rotate PDF | 90/180/270 untuk semua atau halaman tertentu. Pratinjau: halaman langsung ikut berputar |
| Crop PDF | Margin dalam point (72 pt = 1 inci), semua atau halaman tertentu. Pratinjau: margin yang dibuang digelapkan |
| Watermark | Teks diagonal (hanya karakter Latin), semua atau halaman tertentu. Pratinjau: watermark tampil langsung |
| Compare PDF | Bandingkan dua PDF (lama dan baru) halaman demi halaman secara visual: tampil Lama, Baru, dan Perbedaan (merah). Pilihan kepekaan, hanya halaman berbeda atau semua, bisa dibatalkan. Tidak membuat file. Yang dibandingkan tampilan, bukan teksnya |
| Redact PDF | Klik halaman, seret untuk menandai area, klik area untuk menghapus. Halaman yang ditandai dirender ulang jadi gambar dengan hitam yang dibakar ke piksel, dan halaman aslinya tidak disalin ke hasil, jadi teks di bawahnya hilang dari file. Halaman lain tidak diubah. Metadata dokumen (judul, penulis) dan bookmark tidak ikut terbawa |
| Sign PDF | Gambar tanda tangan sendiri di kotak (mouse/layar sentuh), pilih posisi, lebar, dan halaman; pratinjau langsung di thumbnail. Ini tanda tangan visual, bukan tanda tangan digital bersertifikat |
| Edit PDF | Tambah teks (Latin), sorotan, kotak, coretan tangan, dan gambar PNG/JPG di atas halaman. Klik halaman, pakai bilah alat: Pilih (geser, ubah ukuran, klik dua kali untuk edit teks), Teks, **Edit teks** (klik teks asli di halaman lalu ganti isinya: teks lama ditutup kotak warna latar dan diganti teks baru Helvetica; hanya teks mendatar, ukuran/warna ditebak dari halaman, font bisa beda. Teks lama masih ada di dalam file di bawah penutup, jadi untuk data rahasia pakai Redact), Sorot, Kotak, Coret, Gambar; `Ctrl+Z` urungkan, `Delete` hapus. Semua tambahan berada di lapisan atas halaman: isi asli PDF tidak diubah atau dihapus. Urungkan sampai 60 langkah, belum ada ulangi (redo) |
| Page numbers | Posisi, format, semua atau halaman tertentu. Pratinjau: nomor tampil langsung |

Semua tool berbasis halaman memakai pola yang sama: opsi di kiri, thumbnail di kanan yang berubah langsung saat opsi diubah, kolom halaman yang sama (kosong = semua, atau `1-3,5`), dan pesan error langsung kalau rentang salah. Halaman yang tidak ikut diproses diredupkan.
| JPG to PDF | JPG dan PNG |

**Fase 2a (sudah ada, memakai qpdf 12.4.2 yang dibundel di `resources/bin/win/qpdf`, lisensi Apache-2.0)**

| Fitur | Catatan |
|---|---|
| Protect PDF | Password buka, enkripsi AES-256, izin cetak/salin/ubah. Password pemilik dibuat acak; password hilang = file tidak bisa dibuka |
| Unlock PDF | Hapus password. Kosongkan password untuk PDF yang hanya dibatasi izin |
| Repair PDF | Perbaiki struktur file rusak; tidak semua kerusakan bisa dipulihkan |

Password dikirim ke qpdf lewat stdin (tidak tampil di daftar proses) dan tidak boleh memuat baris baru. PDF terkunci tidak bisa dipratinjau.

**Fase 2b: Ghostscript 10.08.0 (dibundel di `resources/bin/win/gs`, lisensi AGPL, dipanggil sebagai proses terpisah)**

| Fitur | Catatan |
|---|---|
| PDF to JPG | Satu JPG per halaman (nama_1.jpg, nama_2.jpg, …), resolusi 72/150/300 dpi, tiga tingkat kualitas, semua halaman atau halaman tertentu dengan pratinjau yang sama seperti Rotate |
| PDF/A | PDF/A-1b, 2b (bawaan), atau 3b. Font disematkan, warna diubah ke sRGB, fitur terlarang (enkripsi, JavaScript, transparansi di PDF/A-1) dibuang. Belum ada validator bawaan: untuk keperluan resmi, cek dengan veraPDF |
| Compress PDF | 3 tingkat (72/150/300 dpi). Hasil menampilkan ukuran sebelum dan sesudah; kalau tidak mengecil, file asli yang disalin |

**Fase 2c: Tesseract 5.4.0 (dibundel di `resources/bin/win/tesseract`, lisensi Apache-2.0, bahasa Indonesia dan Inggris)**

| Fitur | Catatan |
|---|---|
| OCR PDF | Halaman dirender 300 dpi (Ghostscript), dibaca Tesseract, digabung lagi (qpdf). Hasil: PDF yang teksnya bisa dicari/disalin. Teks dan vektor asli halaman ikut menjadi gambar, dan proses lama untuk file besar |

**Fase 2d: LibreOffice (tidak dibundel, harus terpasang di komputer)**

| Fitur | Catatan |
|---|---|
| Office to PDF | Word, Excel, PowerPoint, ODT/ODS/ODP, RTF, TXT, CSV. Path `soffice.exe` di-auto-detect di `C:\Program Files\LibreOffice`, atau pilih lewat tombol "Ubah…" di kartu LibreOffice (disimpan di folder data aplikasi). Konversi diantrekan satu per satu dan memakai profil LibreOffice terpisah, jadi aman walau LibreOffice sedang dibuka. Tanpa pratinjau |

**Belum (perlu program eksternal)**

| Fitur | Engine |
|---|---|
| PDF ke Word/Excel/PowerPoint | Fase 3 (hasil rapi sulit lewat LibreOffice) |

**Fase 3:** PDF ke Word/Excel/PPT yang rapi, Workflow, AI Summarizer/Translate (model lokal).

## Membuat installer

> Folder `resources/bin` (qpdf, Ghostscript, Tesseract) tidak ikut di repo karena ukurannya. Taruh program-programnya di `resources/bin/win/{qpdf,gs,tesseract}` sebelum `npm run dist`, atau pakai installer yang sudah jadi.

```powershell
npm run pack   # folder aplikasi siap pakai di dist/win-unpacked
npm run dist   # installer NSIS di dist/
```

Program bawaan (qpdf, Ghostscript, Tesseract) ikut terpasang di folder `resources/bin`. Daftar komponen dan lisensinya ada di [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); perhatikan catatan AGPL Ghostscript sebelum membagikan di luar organisasi. Installer belum ditandatangani (code signing), jadi Windows SmartScreen bisa memberi peringatan.

## Struktur

```
main.js        proses utama Electron: dialog file, tulis hasil, jalankan tool
preload.js     jembatan IPC (renderer tidak punya akses file langsung)
tools.js       semua logika PDF; tambah fitur baru = tambah satu objek di sini
renderer/      UI (index.html, style.css, app.js), digenerate otomatis dari daftar tool
tools.test.js  tes (node --test)
```

Menambah tool: tambahkan objek `{ id, name, desc, accept, multi, fields, run }` ke array `tools` di `tools.js`. UI otomatis menampilkannya.

## Rencana program eksternal (Fase 2)

Dipanggil dari main process dengan `child_process.spawn` memakai array argumen (bukan string, supaya nama file aman).

- **Ghostscript, Tesseract, qpdf:** dibundel di `resources/bin/` lewat `extraResources` electron-builder. Path: `process.resourcesPath` saat sudah di-package, folder proyek saat development (`app.isPackaged`). Tesseract butuh `TESSDATA_PREFIX` ke folder bahasa (`ind`, `eng`).
- **LibreOffice:** tidak dibundel (terlalu besar). Pengguna menunjuk `soffice.exe` di Settings; aplikasi mencoba auto-detect di `C:\Program Files\LibreOffice\program\soffice.exe`, dan validasi dengan `soffice --version`. Fitur Office nonaktif sampai path valid. Selalu panggil dengan `-env:UserInstallation=file:///<appData>/lo-profile` supaya tidak bentrok dengan LibreOffice yang sedang dibuka pengguna, dan antrekan konversi (satu per satu).

## Membuat installer .exe

Belum disiapkan. Langkah umumnya: `npm i -D electron-builder`, tambah blok `build` di `package.json` (`appId`, target `nsis`), lalu `npx electron-builder --win`.

## Catatan teknis

- Preview memakai build **legacy** `pdfjs-dist` (`node_modules/pdfjs-dist/legacy/...`) karena build biasa butuh fitur browser yang belum ada di Electron 33. Kalau Electron dinaikkan ke versi terbaru, boleh pindah ke build biasa.
- Halaman dimuat dengan CSP ketat (tanpa `eval`, tanpa script inline) dan `contextIsolation` aktif. Renderer hanya bisa membaca file yang dipilih lewat dialog/drop, dan hanya menulis ke folder yang dipilih pengguna.

## Batasan Fase 1

- PDF yang dikunci password ditolak dengan pesan jelas (buka dengan Unlock PDF).
- Aplikasi tidak menimpa file: kalau nama hasil sudah ada, ditambah ` (1)`, ` (2)`, dst.
- Watermark dengan teks non-Latin (mis. Jepang, Arab) belum didukung karena memakai font bawaan PDF.

## Lisensi

Kode ZeroTrustPDF: [MIT](LICENSE). Komponen yang dibundel punya lisensi sendiri (Ghostscript: AGPL-3.0), lihat [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
