# Working Order

Aplikasi web Work Order untuk Engineering: staff semua departemen mengajukan permintaan perbaikan, HOD meng-approve, Engineering (SPV/ACE) meng-assign teknisi, dan sistem mengeskalasi otomatis ke CE/GM. Semua notifikasi dikirim ke WhatsApp.

## Alur kerja

```
Staff submit WO (foto + tanggal dibutuhkan selesai)
   │
   ▼
HOD departemen ── tolak ──► Ditolak (pengaju diberi tahu)
   │ approve
   ▼
Eng SPV / ACE: assign teknisi + estimasi lama pengerjaan
   │   ├─ belum di-assign 1×24 jam ─► eskalasi ke CE
   │   └─ masih belum 1×24 jam lagi ─► eskalasi ke GM
   ▼
On Progress (target = waktu assign + estimasi)
   │   • SPV/ACE boleh ubah timeline selama belum lewat target
   │   • Lewat target ─► eskalasi ke CE → CE boleh perpanjang timeline (maks. 2×)
   │   • Setelah 2× perpanjangan dan lewat target lagi ─► eskalasi ke GM
   ▼
Teknisi/SPV/ACE tandai Selesai (wajib foto sesudah)
```

| Role | Hak akses |
|---|---|
| Staff | Membuat WO, melihat WO departemennya |
| HOD | Approve/tolak WO departemennya. WO yang dibuat HOD langsung ter-approve |
| Teknisi | Melihat & menyelesaikan WO yang ditugaskan ke dirinya |
| Eng SPV / ACE | Assign/ubah teknisi, set estimasi, ubah timeline sebelum lewat target |
| CE | Menerima eskalasi, assign, perpanjang timeline saat lewat target (maks. 2×) |
| GM | Eskalasi akhir, bisa assign & ubah timeline tanpa batas |
| Admin | Kelola pengguna, departemen, log WhatsApp, cek eskalasi manual |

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

Edit `.env`: minimal isi `SESSION_SECRET`, `APP_BASE_URL` (dipakai untuk link di pesan WA), `ADMIN_PASSWORD`, dan pengaturan WhatsApp.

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

## Integrasi WhatsApp

Pilih provider di `.env` lewat `WA_PROVIDER`:

| Provider | Pengaturan | Catatan |
|---|---|---|
| `console` | – | Default. Pesan hanya ditulis ke log server, untuk uji coba |
| `fonnte` | `FONNTE_TOKEN` | [fonnte.com](https://fonnte.com): scan QR dengan nomor WA, salin token device |
| `wablas` | `WABLAS_BASE_URL`, `WABLAS_TOKEN` | Domain server sesuai akun Wablas Anda |
| `meta` | `META_WA_TOKEN`, `META_WA_PHONE_NUMBER_ID`, `META_WA_TEMPLATE_NAME` | WhatsApp Cloud API resmi. Pesan yang dimulai bisnis wajib memakai template yang sudah di-approve, dengan 1 parameter body `{{1}}` (isi notifikasi dimasukkan ke parameter itu) |

Pesan masuk antrean (`wa_messages`) dan dikirim ulang otomatis bila gagal (maks. 5 kali). Di **Admin → WhatsApp & Eskalasi** Anda bisa mengirim pesan tes, melihat log terkirim/gagal, dan mengirim ulang pesan yang gagal. Nomor boleh ditulis `08xx`, `+62xx`, atau `62xx`.

## Eskalasi

Pengecekan berjalan otomatis setiap `ESCALATION_CHECK_INTERVAL_SEC` detik (default 60). Batasnya bisa diatur:

- `ESCALATION_UNASSIGNED_HOURS` (default 24): batas waktu belum di-assign sebelum eskalasi ke CE, lalu ke GM
- `MAX_CE_EXTENSIONS` (default 2): jumlah perpanjangan timeline oleh CE sebelum eskalasi ke GM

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
  services/escalation.js   eskalasi otomatis CE/GM
  services/whatsapp.js     gateway WA (Fonnte / Wablas / Meta / console)
  services/reports.js      export PDF & Excel
  routes/, views/          halaman web (EJS)
test/                      test workflow
```
