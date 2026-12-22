# Working Order

Aplikasi web Work Order untuk Engineering: staff semua departemen mengajukan permintaan perbaikan, HOD meng-approve, Engineering (SPV/ACE) meng-assign teknisi, dan sistem mengeskalasi otomatis ke CE/GM. Notifikasi dikirim di aplikasi dan ke WhatsApp lewat [WAHA](https://waha.devlike.pro).

## Alur kerja

```
Staff submit WO (foto + tanggal dibutuhkan selesai)
   │
   ▼
HOD departemen ── tolak ──► Ditolak (pengaju diberi tahu)
   │ approve
   ▼
Eng SPV / ACE: assign teknisi + estimasi mulai (opsional) + lama pengerjaan
   │   ├─ belum di-assign 1×24 jam ─► eskalasi ke CE
   │   └─ masih belum 1×24 jam lagi ─► eskalasi ke GM
   ▼
On Progress (target = estimasi mulai + lama pengerjaan)
   │   • SPV/ACE boleh ubah timeline selama belum lewat target
   │   • Lewat target ─► eskalasi ke CE → CE boleh perpanjang timeline (maks. 2×)
   │   • Setelah 2× perpanjangan dan lewat target lagi ─► eskalasi ke GM
   ▼
Teknisi tandai Selesai (wajib foto sesudah) ─► Menunggu Validasi
   │   • Eng SPV / ACE / CE memvalidasi ─► Selesai
   │   • atau mengembalikan ke teknisi (dengan catatan) ─► On Progress
   │   (bila SPV/ACE/CE/GM sendiri yang menandai selesai, langsung Selesai)
```

| Role | Hak akses |
|---|---|
| Staff | Membuat WO, melihat WO departemennya |
| HOD | Approve/tolak WO departemennya. WO yang dibuat HOD langsung ter-approve |
| Teknisi | Melihat & menyelesaikan WO yang ditugaskan ke dirinya |
| Eng SPV / ACE | Assign/ubah teknisi, set estimasi, ubah timeline sebelum lewat target, validasi hasil pekerjaan |
| CE | Menerima eskalasi, assign, perpanjang timeline saat lewat target (maks. 2×) |
| GM | Eskalasi akhir, bisa assign & ubah timeline tanpa batas |
| Admin (IT) | Kelola pengguna & nomor WhatsApp, departemen, pengaturan & log notifikasi WhatsApp |

User berrole CE/GM juga menjadi approver untuk departemennya sendiri. Jika sebuah departemen belum punya HOD, approval jatuh ke GM.

## Fitur

- Form WO dengan lampiran gambar (maks. 6; otomatis diperkecil & dikonversi ke JPG) dan tanggal dibutuhkan selesai
- Tampilan mengikuti sistem desain L&B / Levante SPA: sidebar, logo Alana, font Plus Jakarta Sans, mode Light/Dark, dan ramah HP
- Dashboard: Pending / On Progress / Selesai / Lewat Target, plus daftar "Perlu Tindakan Anda"
- Riwayat lengkap tiap WO (approval, assign, setiap perubahan timeline beserta alasannya, eskalasi)
- Notifikasi di aplikasi dan WhatsApp untuk setiap kejadian
- Laporan dengan filter departemen, status, dan periode:
  - **PDF**: ringkasan, tabel semua WO, lalu satu halaman per WO berisi detail, riwayat timeline, foto sebelum & sesudah
  - **Excel**: sheet Ringkasan (per status & per departemen), sheet Work Orders (tanggal, teknisi, target/estimasi, ketepatan waktu, foto sebelum & sesudah) dan sheet Riwayat
  - HOD/staff hanya bisa melaporkan departemennya; Engineering, GM, dan admin bisa melaporkan semua departemen

## Instalasi

Butuh Node.js 20 atau lebih baru.

```bash
npm install
```

```bash
cp .env.example .env
```

Edit `.env`: minimal isi `SESSION_SECRET`, `APP_BASE_URL` (dipakai untuk link di pesan WA), `ADMIN_PASSWORD`, dan pengaturan WAHA (boleh dikosongkan dulu: mode dry-run).

```bash
npm start
```

Buka `http://localhost:3000` dan login sebagai `admin` / password dari `ADMIN_PASSWORD` (default `admin123`; segera ganti). Lalu di menu **Admin**:

1. Sesuaikan daftar **Departemen**.
2. Tambahkan **Pengguna** beserta role, departemen, dan **nomor WhatsApp**-nya.

Untuk mencoba cepat, buat akun demo (password `demo123`):

```bash
npm run seed:demo
```

Data (database SQLite & foto) tersimpan di folder `data/` (bisa diubah lewat `DATA_DIR`). Backup folder ini secara berkala.

## Login lewat Alana Accounts (Google)

Bila `ACCOUNTS_ISSUER`, `ACCOUNTS_CLIENT_ID`, `ACCOUNTS_CLIENT_SECRET` diisi, halaman login menampilkan **Lanjutkan dengan Google**: Alana Accounts (`accounts.alanayogya.id`) membuka layar *Pilih akun* Google lalu kembali ke `{APP_BASE_URL}/api/auth/callback/alana`. Bila `ACCOUNTS_HOTEL` diisi kode hotel WO ini di Accounts (mis. `ROYAL_ALANA`), role & departemen mengikuti penempatan user di hotel itu (tab Assignment); user tanpa hotel itu tidak bisa masuk. Role WO = role web Working Order yang dipilih di Accounts (Staff, HOD, Teknisi, dst.).

- Siapa yang boleh masuk dan role-nya diatur di **Accounts → Manajemen User → Beri akses → Working Order** (role: Staff, HOD, Teknisi, Engineering SPV, ACE, CE, GM, Administrator).
- User, role, departemen, dan nomor WhatsApp dikelola di Accounts (WO tidak punya halaman Pengguna/Departemen). User WO dicocokkan lewat **email**; belum ada → dibuat otomatis. Departemen yang belum ada di WO dibuat dari Accounts. Nomor WhatsApp (dan status verifikasinya) ikut Accounts; kosong di Accounts → nomor lama di WO tetap dipakai.
- Akses dicek ulang ke Accounts setiap 5 menit; dicabut di Accounts → keluar dari WO.
- Keluar juga mengakhiri sesi Accounts.
- Login **username & password** tetap ada di *Cara lain* (mis. akun `admin`).

## Notifikasi WhatsApp (WAHA)

Pesan dikirim per orang (tidak ke grup) dari satu nomor resmi hotel yang login di sesi WAHA. Nomor penerima diambil dari profil pengguna. Semua waktu memakai WIB (Asia/Jakarta) dan dijadwalkan di server.

| | Kejadian | Penerima |
|---|---|---|
| A | WO baru | HOD departemen |
| B | WO disetujui HOD | Eng SPV & ACE |
| C | WO ditolak | Pengaju |
| D | Penugasan | Teknisi yang ditugaskan (no. WO, pekerjaan, lokasi, penugas, estimasi mulai & selesai, instruksi) |
| E | Belum ditugaskan 24 jam setelah approval | CE (sekali; berhenti bila sudah di-assign) |
| F | Masih belum ditugaskan 24 jam setelah E | GM — **nonaktif secara default** (eskalasi GM di aplikasi tetap tercatat) |
| G | Pengingat 24 jam & 1 jam sebelum tenggat | Teknisi + SPV/ACE yang menugaskan. Dijadwal ulang saat timeline berubah; tidak dikirim bila WO selesai/batal |
| H | Lewat tenggat | CE (sekali per versi tenggat; berisi tenggat awal & saat ini, status, jumlah perubahan timeline). GM ikut bila F diaktifkan dan perpanjangan CE sudah habis |
| I | Timeline berubah | Teknisi, pengaju, HOD |
| J | Status berubah (mis. menunggu validasi, dikembalikan, dibatalkan) | Pengaju, HOD, SPV/ACE terkait |
| K | WO selesai (setelah divalidasi) | Pengaju & HOD |

Pelaku sebuah aksi tidak dikirimi pesan tentang aksinya sendiri.

### Pengaturan `.env`

| Variabel | Keterangan |
|---|---|
| `WAHA_BASE_URL` | URL server WAHA, mis. `http://waha:3000`. **Kosong = mode dry-run**: pesan dibuat dan dicatat di log tetapi tidak dikirim |
| `WAHA_API_KEY` | API key WAHA (header `X-Api-Key`). Hanya dipakai di server, tidak pernah dikirim ke browser atau ditulis ke log |
| `WAHA_SESSION` | Nama sesi WAHA (default `default`) |
| `WAHA_WEBHOOK_HMAC_KEY` | Kunci HMAC webhook. Kosong = webhook nonaktif |
| `WAHA_TIMEOUT_MS` | Batas waktu request ke WAHA (default 15000) |
| `NOTIF_DRY_RUN` | `1` = paksa dry-run walau `WAHA_BASE_URL` diisi |
| `NOTIF_SCHEDULER_INTERVAL_SEC` | Interval scheduler (default 30) |

Di sesi WAHA, pasang webhook ke `{APP_BASE_URL}/webhooks/waha` dengan event `message.ack` dan `session.status`, serta `hmac.key` yang sama dengan `WAHA_WEBHOOK_HMAC_KEY`. Dengan webhook, status pesan naik dari *Terkirim* ke *Diterima*/dibaca, dan admin langsung tahu bila sesi terputus.

### Admin → Notifikasi WhatsApp

- **Status**: mode (dry-run/live), status sesi WAHA, jumlah pesan terkirim/antre/gagal, pesan tes, kirim ulang yang gagal, jalankan scheduler.
- **Log pesan**: setiap pesan tercatat (WO, penerima, nomor, jenis, isi, status `PENDING/SENDING/SENT/DELIVERED/FAILED/SKIPPED/CANCELLED`, ID pesan WAHA, jumlah percobaan, error, waktu). Pengguna tanpa nomor valid tercatat sebagai *Dilewati*.
- **Jadwal**: job eskalasi, pengingat, dan cek lewat tenggat per WO; bisa dibatalkan manual.
- **Pengaturan**: aktif/nonaktif global dan per jenis, waktu pengingat, interval eskalasi CE/GM, WhatsApp ke GM, jam tenang (default 22:00–06:00, hanya menahan pengingat), retry, jeda antar pesan, nama pengirim.
- Di halaman edit pengguna ada tombol **Cek nomor WhatsApp** (format + `check-exists` WAHA).

API JSON untuk admin tersedia di `/api/notifications/*` (status, logs, retry, jobs, settings, test, validasi nomor, run). Request yang mengubah data wajib menyertakan header `X-CSRF-Token`.

### Keandalan

- Pesan ditulis ke log dulu, lalu dikirim asinkron oleh worker (satu per satu, dengan jeda). Kunci idempotensi unik per jenis + WO + kejadian + nomor, sehingga nomor yang sama tidak menerima pesan ganda untuk kejadian yang sama.
- Gagal sementara (jaringan, HTTP 5xx/429) diulang dengan jeda 1, 5, 15, 60, 180 menit (maks. 5 kali). Error permanen (4xx) langsung *Gagal*. Timeout ditandai *Gagal — cek manual* agar tidak terkirim dua kali.
- Bila sesi WAHA tidak `WORKING`, antrean ditahan tanpa menghabiskan jatah percobaan, dan admin mendapat notifikasi di aplikasi sekali per perubahan status.
- Modul notifikasi tidak pernah mengubah status WO, meng-approve, atau meng-assign. Penanda eskalasi dan riwayat ditulis oleh aplikasi lewat hook.

## Eskalasi

Penjadwalan eskalasi dilakukan oleh scheduler notifikasi; intervalnya diatur di Admin → Notifikasi WhatsApp → Pengaturan. `MAX_CE_EXTENSIONS` (default 2) menentukan jumlah perpanjangan timeline oleh CE sebelum eskalasi ke GM.

## Produksi

- Jalankan dengan process manager, mis. `pm2 start src/server.js --name working-order`
- Pasang di belakang reverse proxy HTTPS (nginx/Caddy), lalu set `TRUST_PROXY=1` dan `COOKIE_SECURE=1`
- Set `SESSION_SECRET` ke string acak panjang (`openssl rand -hex 32`)

## Test

```bash
npm test
```

## Struktur

```
src/
  server.js, app.js        entry point & konfigurasi Express
  db.js                    skema SQLite & seed awal
  services/workorders.js   aturan workflow & hak akses
  services/notify.js       notifikasi di aplikasi
  services/notificationAdapter.js  penghubung aplikasi ↔ modul notifikasi (data WO, hook eskalasi)
  notifications/           modul WhatsApp (WAHA): klien WAHA, template, antrean & log,
                           scheduler, pengaturan, validasi nomor
  routes/webhooks.js       webhook WAHA (HMAC)
  routes/notificationsApi.js  API admin notifikasi
  services/reports.js      export PDF & Excel
  routes/, views/          halaman web (EJS)
test/                      test workflow & 14 skenario notifikasi (mock WAHA)
```
