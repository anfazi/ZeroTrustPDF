# Komponen pihak ketiga

ZeroTrustPDF memakai komponen berikut. Teks lisensi lengkap ada di folder masing-masing (di `resources/bin/win/...` untuk program yang dibundel, di `node_modules/...` untuk pustaka JavaScript) dan ikut terpasang bersama aplikasi.

## Program yang dibundel (`resources/bin/win`)

| Komponen | Versi | Lisensi | Berkas lisensi | Sumber |
|---|---|---|---|---|
| qpdf | 12.4.2 | Apache-2.0 | `qpdf/LICENSE.txt`, `qpdf/NOTICE.md` | https://github.com/qpdf/qpdf |
| Ghostscript | 10.08.0 | **AGPL-3.0** | `gs/COPYING` | https://ghostscript.com/releases/ , https://github.com/ArtifexSoftware/ghostpdl |
| Tesseract OCR (build UB Mannheim) | 5.4.0.20240606 | Apache-2.0 | `tesseract/LICENSE` | https://github.com/tesseract-ocr/tesseract , https://github.com/UB-Mannheim/tesseract |
| tessdata_fast (data bahasa `ind`, `eng`) | main | Apache-2.0 | (sama dengan Tesseract) | https://github.com/tesseract-ocr/tessdata_fast |

### Catatan Ghostscript (AGPL-3.0)

Ghostscript tidak di-link ke aplikasi: ZeroTrustPDF hanya menjalankannya sebagai proses terpisah (`gswin64c.exe`) dan membaca hasilnya dari berkas. Siapa pun yang menerima ZeroTrustPDF bersama Ghostscript berhak atas kode sumber Ghostscript sesuai AGPL-3.0; kode sumber versi 10.08.0 tersedia di tautan di atas. Untuk dibagikan di luar organisasi tanpa memenuhi kewajiban AGPL, perlu lisensi komersial dari Artifex.

## Pustaka JavaScript

| Komponen | Lisensi |
|---|---|
| pdf-lib | MIT |
| pdf.js (`pdfjs-dist`) | Apache-2.0 |
| Electron | MIT (Chromium dan komponennya punya lisensi masing-masing, lihat `LICENSES.chromium.html` di paket Electron) |

## Tidak dibundel

| Komponen | Lisensi | Catatan |
|---|---|---|
| LibreOffice | MPL-2.0 | Harus terpasang sendiri di komputer; ZeroTrustPDF hanya memanggil `soffice.exe` yang ditunjuk pengguna. |
