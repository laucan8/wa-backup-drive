# WA Backup Drive

Aplikasi web **lokal** (Node.js, dibuka di `http://localhost:3000`) untuk memindahkan hasil **Export Chat WhatsApp iPhone** ke **Google Drive**, memverifikasi bahwa semuanya sudah sampai dengan utuh, lalu memandu penghapusan yang aman di iPhone supaya memori lega.

```
iPhone ──(Export Chat .zip / Save to Camera Roll)──▶ laptop ──▶ aplikasi ini ──▶ Google Drive
                                                         │
                                                         └─ verifikasi jumlah file, ukuran & MD5 ─▶ "aman dihapus"
```

## Isi

- [Fitur](#fitur)
- [Batasan yang perlu diketahui](#batasan-yang-perlu-diketahui-baca-dulu)
- [Instalasi — Windows (Acer)](#instalasi--windows-acer)
- [Instalasi — Mac](#instalasi--mac)
- [Membuat kredensial Google Drive API (OAuth client)](#membuat-kredensial-google-drive-api-oauth-client)
- [Cara pakai, langkah demi langkah](#cara-pakai-langkah-demi-langkah)
- [Struktur folder di Google Drive](#struktur-folder-di-google-drive)
- [Pengaturan lanjutan (.env)](#pengaturan-lanjutan-env)
- [Pemecahan masalah](#pemecahan-masalah)
- [Untuk pengembang](#untuk-pengembang)

## Fitur

- **Semua chat sekaligus dari backup iPhone di laptop** (Apple Devices/iTunes di Windows, Finder di Mac, backup *tidak terenkripsi*): aplikasi membaca `ChatStorage.sqlite` + folder media WhatsApp di dalam backup, lalu memilah **semua chat** per bulan lengkap dengan transkrip — tanpa Export Chat satu per satu. Media dirujuk langsung dari backup (tidak disalin dua kali). Butuh Node.js 22.13+.
- **Drag & drop** satu atau banyak file `.zip` hasil Export Chat (juga foto/video lepas dari Camera Roll).
- **Parser `_chat.txt`** format iPhone (Indonesia/Inggris, 24 jam atau AM/PM; format Android juga dikenali). Urutan tanggal (DMY/MDY) dideteksi otomatis.
- Setiap media dipetakan ke **bulan pengirimannya** (dari baris chat → nama file → tanggal file).
- **Struktur Drive**: `Backup WhatsApp/[nama chat]/[tahun-bulan]/…`, plus transkrip per bulan `percakapan-YYYY-MM.txt` dan salinan utuh `_chat_ekspor-….txt`.
- **Login OAuth dengan akun Google Anda sendiri.** Izin yang diminta hanya `drive.file`: aplikasi hanya bisa melihat file yang ia buat sendiri, bukan isi Drive Anda yang lain.
- **Upload resumable** dalam potongan 8 MB, 3 file paralel. Kalau internet putus, aplikasi mencoba lagi sendiri (jeda bertahap sampai 60 detik) dan **melanjutkan dari byte terakhir**. Ini juga berlaku setelah laptop di-restart atau aplikasi ditutup.
- **Verifikasi setelah upload**: jumlah file, total ukuran, dan **checksum MD5** setiap file di Drive dibandingkan dengan salinan lokal. File yang tidak cocok otomatis diunggah ulang.
- **Anti-duplikat**: kalau chat yang sama diekspor ulang, file yang identik di Drive tidak diunggah dua kali.
- **Dashboard**: chat yang sudah/belum ter-backup, total ukuran, rincian per jenis (foto/video/audio/dokumen/stiker), kuota Drive, dan **estimasi ruang iPhone yang bisa dibebaskan**.
- **Daftar chat di iPhone**: Anda catat nama & ukuran chat dari *Manage Storage*, lalu dashboard menandai mana yang **belum** di-backup.
- **Mode "media dulu"**: foto/video terbesar diunggah duluan supaya ruang cepat lega.
- **Deteksi media yang tidak ikut ekspor** ("image omitted", lampiran yang disebut di chat tapi tidak ada di zip). Chat seperti ini diberi peringatan kuning dan **tidak dimasukkan ke daftar "aman dihapus"**.
- **Panduan hapus aman** di iPhone (WhatsApp › Settings › Storage and Data › Manage Storage), hanya untuk chat yang terverifikasi.
- **Backup ke laptop** (tanpa Google): salin ke `Documents\Backup WhatsApp\[nama chat]\[tahun-bulan]\…` (folder bisa diubah), lalu diverifikasi ukuran & MD5 per file. Nanti bisa diunggah ke Drive langsung dari salinan laptop itu.
- **Folder inbox** menerima `.zip` maupun foto/video lepas (mis. hasil *Import* Camera Roll lewat kabel di app Photos Windows).
- Tombol **Bersihkan file sementara** untuk menghapus salinan sementara di laptop setelah terverifikasi. File di Drive tidak tersentuh.

## Batasan yang perlu diketahui (baca dulu)

1. **Tidak ada jalan langsung dari iPhone ke aplikasi ini.** iOS tidak menyediakan API untuk mengambil data WhatsApp, dan backup iCloud WhatsApp tidak bisa dibaca. Ada dua jalur sah: (a) **backup lokal iPhone ke laptop** (Apple Devices/Finder, tidak terenkripsi) yang lalu dibongkar aplikasi ini — semua chat sekaligus, tapi butuh ruang disk besar dan waktu backup lama; atau (b) **Export Chat per chat** secara manual.
2. **Ekspor bisa tidak lengkap.** Secara luas dilaporkan bahwa ekspor *dengan media* hanya memuat sekitar 10.000 pesan terbaru, dan ekspor tanpa media sekitar 40.000. Media yang lebih lama muncul sebagai "omitted". WhatsApp tidak memberi peringatan soal ini, tetapi aplikasi ini mendeteksinya. Media lama harus diamankan lewat **Save to Camera Roll** (lihat tab *Panduan iPhone*).
3. **Ini arsip, bukan backup yang bisa di-restore.** Hasilnya file teks dan media di Drive yang bisa dibuka dan dicari, tetapi **tidak bisa dikembalikan ke dalam WhatsApp** sebagai riwayat chat.
4. **Estimasi ruang iPhone adalah perkiraan.** Angkanya dihitung dari ukuran media hasil ekspor. Ruang yang benar-benar lega bisa berbeda karena cache WhatsApp, thumbnail, salinan di app Photos (bila *Save to Camera Roll* aktif), dan media yang tidak ikut diekspor.
5. **Aplikasi tidak menghapus apa pun di iPhone.** Penghapusan Anda lakukan sendiri di WhatsApp, mengikuti panduan.
6. **Butuh ruang disk sementara di laptop**, kira-kira sebesar isi zip (lebih kalau unggah lewat browser, karena ada salinan zip). Bersihkan dengan tombol *Bersihkan file lokal* setelah terverifikasi, atau arahkan `DATA_DIR` ke disk eksternal.
7. **Mode "Testing" Google**: bila aplikasi OAuth Anda masih berstatus *Testing*, Google mengakhiri sesi login setiap **7 hari**. Aplikasi akan meminta login ulang; upload lanjut dari titik terakhir. Cara menghindarinya ada di langkah 6 bagian kredensial.
8. Aplikasi hanya mendengarkan di `127.0.0.1`, jadi tidak bisa dibuka dari perangkat lain di jaringan. Jalankan di laptop tempat file .zip berada.

## Instalasi — Windows (Acer)

1. Pasang **Node.js LTS** (versi 18.17 atau lebih baru) dari <https://nodejs.org> → unduh *Windows Installer (.msi)* → Next sampai selesai.
2. Ambil kode aplikasi:
   - **Tanpa Git:** buka halaman repo ini → tombol hijau **Code** → **Download ZIP** → klik kanan → *Extract All* (mis. ke `C:\WABackup`).
   - **Dengan Git:** `git clone https://github.com/laucan8/wa-backup-drive.git`
3. Buka foldernya, lalu **klik dua kali `start-windows.bat`**. Saat pertama kali, skrip memasang dependensi (sekitar 1 menit), lalu browser terbuka ke `http://localhost:3000`.
   - Kalau muncul *Windows protected your PC*, klik **More info** → **Run anyway**.
   - Kalau Windows Firewall bertanya, akses jaringan tidak diperlukan (aplikasi hanya lokal), jadi boleh *Cancel*.
4. Biarkan jendela hitam (terminal) tetap terbuka selama memakai aplikasi. Tutup jendela itu untuk berhenti.

Alternatif lewat terminal (PowerShell):

```powershell
cd C:\WABackup\wa-backup-drive
npm install --omit=dev
npm start
```

## Instalasi — Mac

1. Pasang **Node.js LTS** dari <https://nodejs.org> (*macOS Installer .pkg*), atau `brew install node` bila memakai Homebrew.
2. Ambil kode: **Code → Download ZIP** lalu ekstrak, atau `git clone https://github.com/laucan8/wa-backup-drive.git`.
3. Pertama kali saja, buka Terminal dan izinkan skrip start dijalankan:
   ```bash
   cd ~/Downloads/wa-backup-drive   # sesuaikan lokasi
   chmod +x start-mac.command
   ```
4. **Klik dua kali `start-mac.command`.** Bila macOS menolak ("unidentified developer"), klik kanan → **Open** → **Open**. Browser terbuka ke `http://localhost:3000`.

Alternatif: `npm install --omit=dev && npm start` di Terminal.

## Membuat kredensial Google Drive API (OAuth client)

Langkah ini dilakukan **sekali saja**, sekitar 10 menit, di <https://console.cloud.google.com> dengan akun Google Anda. Nama menu di Console kadang berubah sedikit, tetapi alurnya sama.

1. **Buat project**: klik pemilih project di kiri atas → **New Project** → nama mis. `WA Backup` → **Create** → pastikan project itu yang terpilih.
2. **Aktifkan Drive API**: menu ☰ → **APIs & Services** → **Library** → cari **Google Drive API** → **Enable**.
3. **Layar persetujuan OAuth**: menu ☰ → **APIs & Services** → **OAuth consent screen** (di Console baru bernama **Google Auth Platform**) → **Get started**.
   - *App name*: `WA Backup`, *User support email*: email Anda.
   - *Audience*: **External**.
   - *Contact information*: email Anda → setujui kebijakan → **Create**.
4. **Tambahkan diri Anda sebagai test user**: **Audience** → **Test users** → **Add users** → masukkan alamat Gmail Anda → **Save**.
5. **Buat OAuth client**: **Clients** (atau *Credentials* → *Create credentials* → *OAuth client ID*) → **Create client** →
   - *Application type*: **Desktop app**
   - *Name*: `WA Backup Desktop` → **Create** → **Download JSON**.
6. *(Opsional, supaya tidak perlu login ulang tiap 7 hari)*: **Audience** → **Publish app** → *In production*. Aplikasi ini hanya memakai izin `drive.file`, yang oleh Google digolongkan *non-sensitive*, jadi biasanya tidak perlu proses verifikasi. Saat login, Google mungkin tetap menampilkan peringatan "app belum diverifikasi". Karena ini aplikasi Anda sendiri, klik **Advanced** → **Go to WA Backup (unsafe)**.
7. Di aplikasi: tab **Pengaturan** → *1. Kredensial Google* → pilih file JSON yang tadi diunduh. Cara lain: ganti nama file itu menjadi `credentials.json` dan taruh di folder aplikasi.
8. Klik **Login dengan Google** → pilih akun Anda → izinkan akses *"See, edit, create, and delete only the specific Google Drive files you use with this app"*.

> File `credentials.json`, `data/token.json`, dan `.env` **tidak pernah** di-commit (sudah ada di `.gitignore`). Jangan bagikan file-file itu.

## Cara pakai, langkah demi langkah

**Persiapan (sekali):** instal (lihat di atas) → buat kredensial → login.

### Jalur cepat: semua chat sekaligus lewat backup iPhone (disarankan)

1. Pasang **Apple Devices** (Microsoft Store) di Windows, atau pakai Finder di Mac.
2. Pastikan ruang disk cukup (≈ ukuran terpakai iPhone di luar foto iCloud). Bila C: sempit: tab **Impor file › A › "Ruang C: kurang?"** → arahkan backup ke `D:\iPhoneBackup` **sebelum** backup pertama.
3. Colok iPhone, buka kunci, ketuk **Trust**. Di Apple Devices: **Backup all of the data on your iPhone to this computer**, pastikan **Encrypt local backup TIDAK dicentang**, klik **Back Up Now**. Tunggu sampai selesai (bisa berjam-jam untuk ratusan GB).
4. Tab **Impor file › Cari backup iPhone** → **Impor semua chat WhatsApp**.
5. Dashboard → **Simpan semua ke laptop** (dan/atau upload ke Drive) → tunggu ✓.
6. Hapus media di iPhone sesuai tab **Hapus aman**.

> Catatan: backup **terenkripsi** tidak bisa dibaca aplikasi ini. Backup tidak terenkripsi tidak menyertakan data Kesehatan, kata sandi Wi-Fi/Keychain — tidak masalah untuk WhatsApp. Struktur database WhatsApp bisa berubah di versi mendatang; kalau impor gagal, laporkan pesan error-nya.

### Jalur per chat: Export Chat

**1. Petakan chat terbesar di iPhone**
WhatsApp › **Settings** › **Storage and Data** › **Manage Storage**. Daftar chat di sana sudah terurut dari yang terbesar. Di Dashboard aplikasi, bagian **Daftar chat di iPhone**, catat nama dan ukuran chat yang ingin dibackup (mis. `Keluarga Besar`, `2,3 GB`). Tulis nama chat persis seperti di WhatsApp supaya status *sudah/belum* bisa dicocokkan.

**2. Export Chat di iPhone (ulangi per chat, mulai dari yang terbesar)**
Buka chat → ketuk nama kontak/grup → **Export Chat** → **Attach Media** / *With all media* → **Save to Files**.

**3. Pindahkan .zip ke laptop**
- Mac: AirDrop dari app Files, atau colok kabel → Finder → iPhone → tab Files.
- Windows: colok kabel → app *Apple Devices*/iTunes → *File Sharing*, atau lewat iCloud Drive (icloud.com) atau app Google Drive di iPhone lalu unduh di laptop.

**4. Impor**
Tab **Impor file** → seret satu atau beberapa `.zip` ke kotak. Untuk zip yang sangat besar (beberapa GB), taruh file di folder `inbox/` aplikasi, lalu klik **Pindai folder inbox**. Cara ini lebih hemat disk.

**5. Unggah**
Dashboard → pilih **Mode**: *Normal* atau *Media dulu* (disarankan bila iPhone sudah sangat penuh) → **Mulai / Lanjutkan**. Upload boleh dijeda, laptop boleh di-sleep, dan internet boleh putus. Aplikasi melanjutkan sendiri saat dibuka lagi.

**5b. (Opsional / tanpa Google) Simpan ke laptop**
Dashboard → **Simpan semua ke laptop**, atau tombol **Simpan ke laptop** per chat. Folder tujuan bawaan `Documents\Backup WhatsApp` (ubah di *Pengaturan › Backup ke laptop*, mis. ke disk eksternal `D:\Backup WhatsApp`). Setiap file disalin lalu MD5-nya dicek ulang. Ingat: ini baru **satu salinan** — idealnya tambahkan Drive atau disk eksternal sebelum menghapus dari iPhone.

**6. Tunggu status ✓ Terverifikasi**
Setelah semua file sebuah chat terunggah, aplikasi otomatis mencocokkan **jumlah file, total ukuran, dan MD5** dengan Drive. Kartu *Bisa dibebaskan di iPhone* bertambah.

**7. Perhatikan peringatan kuning**
Peringatan *"media … TIDAK ikut dalam ekspor"* berarti sebagian media hanya ada di iPhone. Amankan dulu lewat *Media, Links, and Docs → Select → Save*, lalu impor sebagai foto/video lepas. Kalau tidak, hapus hanya media pada periode yang tercantum.

**8. Hapus aman di iPhone**
Tab **Hapus aman di iPhone** menampilkan daftar chat yang aman. Ikuti langkahnya: WhatsApp › Settings › Storage and Data › **Manage Storage** › pilih chat › **Select** › **Select All** → hapus. Cek juga app Photos bila *Save to Camera Roll* aktif.

**9. Bersihkan laptop**
Pada chat terverifikasi, klik **Bersihkan file lokal**.

## Struktur folder di Google Drive

```
Backup WhatsApp/
├── Keluarga Besar/
│   ├── _chat_ekspor-20261203-0215.txt        ← salinan utuh _chat.txt
│   ├── 2024-01/
│   │   ├── percakapan-2024-01.txt            ← transkrip bulan itu
│   │   ├── 00000012-PHOTO-2024-01-05-10-23-01.jpg
│   │   └── 00000019-VIDEO-2024-01-20-19-02-11.mp4
│   └── 2024-02/ …
└── Media Lepas (Camera Roll)/
    └── 2023-11/ …
```

Folder ini dibuat oleh aplikasi. Karena izin `drive.file`, aplikasi tidak melihat folder lain di Drive Anda. Folder ini boleh Anda pindahkan di Drive. Kalau folder dihapus atau dibuang ke Trash, aplikasi akan membuatnya ulang saat upload berikutnya.

## Pengaturan lanjutan (.env)

Salin `.env.example` menjadi `.env` lalu ubah sesuai kebutuhan:

| Kunci | Fungsi | Default |
|---|---|---|
| `GOOGLE_ACCOUNT` | Mengarahkan login ke akun ini dan memberi peringatan bila login dengan akun lain | (kosong) |
| `PORT` | Port aplikasi | `3000` |
| `UPLOAD_LANES` | Jumlah file yang diunggah paralel | `3` |
| `DATA_DIR` | Lokasi data kerja (bisa di disk eksternal) | `./data` |
| `INBOX_DIR` | Folder pindai .zip besar & foto/video lepas | `./inbox` |
| `LOCAL_BACKUP_DIR` | Folder backup ke laptop (bisa juga diatur di UI) | `Documents\Backup WhatsApp` |

## Pemecahan masalah

| Gejala | Solusi |
|---|---|
| `Error 403: access_denied` saat login | Email Anda belum ditambahkan sebagai **Test user** (langkah 4 kredensial). |
| `redirect_uri_mismatch` | Client yang dibuat bukan tipe **Desktop app**. Buat ulang dengan tipe Desktop app. |
| "Sesi Google berakhir — silakan login ulang" | Wajar pada mode *Testing* (7 hari). Login ulang lalu klik Mulai. Upload lanjut dari titik terakhir. |
| "Ruang Google Drive penuh" | Kosongkan ruang (ingat, kuota keluarga dipakai bersama anggota lain), lalu klik Mulai. |
| Status *Perlu tindakan* | Lihat daftar file gagal → **Coba lagi yang gagal**. Bila masih gagal, **Verifikasi ulang**. |
| "File .zip tidak bisa dibuka" | File belum selesai tersalin dari iPhone atau rusak. Salin ulang / ekspor ulang. |
| Port 3000 sudah dipakai | Isi `PORT=3001` di `.env`. |
| Tanggal/bulan media terasa salah | Aplikasi memakai tanggal dari baris chat. Chat berformat MDY yang semua tanggalnya ≤ 12 bisa terbaca sebagai DMY. Kirim contoh baris `_chat.txt` lewat Issue. |

## Untuk pengembang

```bash
npm install
npm test        # parser + uji ujung-ke-ujung terhadap server Google Drive tiruan
npm start
```

Uji ujung-ke-ujung menjalankan alur lengkap: impor zip → upload resumable dengan **koneksi yang sengaja diputus di tengah file** → lanjut otomatis → verifikasi MD5 → impor ulang chat yang sama (harus terdeteksi duplikat).

Struktur kode:

```
server.js          Express API + OAuth callback (hanya 127.0.0.1)
lib/parser.js      parser _chat.txt, tanggal dari nama file, jenis media
lib/importer.js    ekstrak zip (yauzl, streaming + MD5), transkrip per bulan, deteksi media hilang
lib/drive.js       OAuth (google-auth-library), REST Drive v3, upload resumable
lib/worker.js      antrean paralel, retry/backoff, mode media-dulu, verifikasi
lib/state.js       status di data/state.json (tulis atomik)
public/            UI (HTML/CSS/JS polos, Bahasa Indonesia)
```

Lisensi: MIT.
