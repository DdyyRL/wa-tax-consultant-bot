# Bot WhatsApp Grup Konsultan Pajak (Fonnte + Google Gemini API)

Aplikasi backend **Node.js + TypeScript (Express.js)** production-ready untuk mengotomasi balasan pertanyaan pajak klien di **Grup WhatsApp** berdasarkan lampiran **PDF** atau **foto** (Faktur Pajak, Bukti Potong PPh, Surat SP2DK DJP, dan dokumen pajak lainnya) menggunakan **Fonnte** dan **Google Gemini API (`@google/genai`)**.

---

## Fitur Utama

1. **Respon Webhook Instan (`HTTP 200`) + Proses Background**
   - Endpoint `POST /webhook/fonnte` langsung mengembalikan HTTP `200` agar webhook Fonnte tidak pernah timeout, lalu menjalankan seluruh alur secara asynchronous di background.
2. **Filter Grup, Whitelist, Anti-Loop, & Mode Discovery**
   - Hanya memproses pesan dari grup (`sender` berakhiran `@g.us`).
   - Otomatis mengabaikan pesan dari nomor bot sendiri (`member === device`).
   - Mendukung `ALLOWED_GROUP_IDS` (banyak grup dipisah koma). Jika dikosongkan, bot otomatis masuk **Mode Discovery** dan mencetak `Group ID` ke console agar mudah disalin.
3. **Smart Debounce Buffer (`DEBOUNCE_MS`, default 8 detik) + Trigger Kata Kunci Teks**
   - Di grup WA, klien sering mengirim foto/PDF lebih dulu, lalu beberapa detik kemudian mengirim halaman tambahan atau mengetik pertanyaannya di bubble chat terpisah.
   - Bot menggabungkan seluruh lampiran dan teks susulan per `${sender}_${member}` selama timer aktif dan mereset timer setiap ada kiriman baru.
   - Untuk **pesan teks saja tanpa lampiran**, bot hanya aktif jika mengandung kata kunci pajak terdaftar di `TEXT_TRIGGER_KEYWORDS` (default: `pajak,tanya,tax,tarif,jasa,badan,masa,PPN,PPh`). Obrolan biasa di grup diabaikan 100% tanpa memanggil Gemini API.
4. **Native Multimodal Gemini (`@google/genai`)**
   - Membaca file PDF dan gambar (`jpg`, `jpeg`, `png`, `webp`) langsung via inline base64 tanpa layanan OCR terpisah.
   - Dilengkapi deteksi MIME type berlapis (magic bytes + HTTP `Content-Type` + ekstensi file) dan batas ukuran maksimal 15 MB/file.
5. **Persona Konsultan Pajak Indonesia Natural & Tanpa Disclaimer**
   - Menjawab hangat dan lugas layaknya konsultan pajak manusia di WA kantor, tanpa menyebut diri sebagai AI/bot dan tanpa disclaimer generik.
   - Penanganan khusus untuk **Faktur Pajak / Bukti Potong PPh** (kode transaksi, syarat & batas waktu kredit 3 masa pajak, Coretax, anti-halusinasi foto buram), **Surat SP2DK DJP** (ekstraksi poin temuan, batas 14 hari kalender, daftar dokumen pendukung), serta filter otomatis `[SKIP_REPLY]` untuk foto/PDF non-pajak (meme, makanan, ucapan, dll.).
6. **Pengiriman Aman & Rapi di WhatsApp via Fonnte**
   - Konversi Markdown AI ke format WhatsApp (`*bold*`, `- poin`, tanpa `###` atau tabel berantakan).
   - Jeda natural acak **3–5 detik** + status `typing: true` agar terasa manusiawi dan aman dari deteksi spam WA.
   - Auto-split otomatis jika balasan lebih dari **3.500 karakter** berdasarkan batas paragraf dengan jeda 2 detik antar pesan.

---

## Struktur Project

```text
.
├── scripts/
│   └── testWebhook.ts         # Simulasi webhook lokal & unit test offline
├── src/
│   ├── config/
│   │   └── env.ts             # Loader & validasi environment variables
│   ├── prompts/
│   │   └── taxPrompt.ts       # System prompt & builder prompt konsultan pajak
│   ├── services/
│   │   ├── bufferService.ts   # Smart Debounce Buffer per grup + member
│   │   ├── fonnteService.ts   # Pengiriman balasan WA via Fonnte API
│   │   └── geminiService.ts   # Download lampiran & analisis multimodal Gemini
│   ├── types/
│   │   └── index.ts           # Definisi tipe TypeScript
│   ├── utils/
│   │   ├── logger.ts          # Structured JSON console logger
│   │   └── waFormatter.ts     # Konverter Markdown -> WA & pemecah pesan 3500 char
│   └── index.ts               # Express server (POST /webhook/fonnte & GET /health)
├── .env.example
├── .gitignore
├── package.json
├── tsconfig.json
└── README.md
```

---

## Prasyarat

- **Node.js v20+** (disarankan LTS terbaru) dan **npm**.
- Akun **Fonnte** dengan perangkat WhatsApp aktif (sudah scan QR & terhubung) serta paket yang mendukung penerimaan media/webhook.
- **Google Gemini API Key** dari [Google AI Studio](https://aistudio.google.com/apikey).

---

## Panduan Instalasi & Setup

### 1. Install Dependencies

```bash
npm install
```

### 2. Konfigurasi File `.env`

Salin file `.env.example` menjadi `.env`:

```bash
# Windows PowerShell
Copy-Item .env.example .env

# Linux / macOS
cp .env.example .env
```

Lalu isi nilai variabel di `.env`:

```env
PORT=3000
FONNTE_TOKEN=isi_device_token_fonnte_tanpa_bearer
GEMINI_API_KEY=isi_api_key_gemini_anda
GEMINI_MODEL=gemini-3.5-flash-lite
ALLOWED_GROUP_IDS=
DEBOUNCE_MS=8000
MAX_FILE_SIZE_MB=15
GEMINI_TIMEOUT_MS=90000
```

> **Catatan Model Gemini:** Model lama `gemini-2.5-flash` sudah deprecated pada Google Gemini API terbaru, sehingga default di project ini menggunakan **`gemini-helium`** (model cepat dan efisien untuk analisis multimodal PDF & gambar). Anda tetap bisa mengganti `GEMINI_MODEL` kapan saja melalui `.env` (misal ke `gemini-4-neon` atau `gemini-4-carbon` untuk penalaran pajak yang lebih mendalam).

> **Catatan Penting Fonnte Token:** Pastikan `FONNTE_TOKEN` diisi **raw device token** langsung dari dashboard Fonnte (Menu **Device -> Token**), **JANGAN** menambahkan kata `Bearer ` di depannya.

### 3. Jalankan Server Lokal (Development)

```bash
npm run dev
```

Cek status server di browser atau curl:

```bash
curl http://localhost:3000/health
```

---

## Cara Setup Webhook di Dashboard Fonnte

Agar Fonnte dapat mengirim pesan masuk ke server Anda, server harus memiliki URL HTTPS publik.

### A. Untuk Pengujian Lokal (Memakai ngrok / Cloudflare Tunnel)

```bash
# Contoh dengan ngrok
ngrok http 3000

# Atau dengan Cloudflare Tunnel
cloudflared tunnel --url http://localhost:3000
```

Salin URL publik HTTPS yang muncul (misal `https://abc123.ngrok-free.app`), maka endpoint webhook Anda adalah:

```text
https://abc123.ngrok-free.app/webhook/fonnte
```

### B. Memasukkan URL Webhook di Fonnte

1. Login ke [dashboard Fonnte](https://md.fonnte.com/).
2. Buka menu **Device**, lalu klik **Edit** pada nomor WhatsApp bot Anda.
3. Masukkan URL `https://domain-anda.com/webhook/fonnte` ke kolom **Webhook URL**.
4. Pastikan opsi **Autoread** / **Webhook** aktif dan simpan pengaturan.

---

## Cara Mendapatkan Group ID (Mode Discovery)

1. Kosongkan `ALLOWED_GROUP_IDS=` di file `.env` lalu jalankan server.
2. Masukkan nomor WA bot ke grup klien yang diinginkan.
3. Kirim pesan apa saja di grup tersebut (dari nomor lain, bukan nomor bot).
4. Lihat terminal/console server, akan muncul log JSON seperti ini:
   ```json
   {
     "timestamp": "2026-12-30T04:00:00.000Z",
     "level": "INFO",
     "event": "DISCOVERY_MODE_GROUP_DETECTED",
     "groupId": "120363012345678901@g.us",
     "senderName": "Pak Budi",
     "hint": "Salin Group ID \"120363012345678901@g.us\" ke ALLOWED_GROUP_IDS di file .env untuk membatasi grup aktif."
   }
   ```
5. Salin nilai `groupId` tersebut ke `.env`:
   ```env
   ALLOWED_GROUP_IDS=120363012345678901@g.us,120363098765432109@g.us
   ```
6. Restart server. Kini bot hanya merespons grup yang terdaftar.

---

## Pengujian & Simulasi Lokal

### 1. Unit Test Offline (Tanpa API Key)

Menguji konversi format WhatsApp (`waFormatter`), pemecahan pesan >3.500 karakter, dan logika Smart Debounce Buffer:

```bash
npm run test:unit
```

### 2. Simulasi Webhook End-to-End

Jalankan server di terminal pertama (`npm run dev`), lalu jalankan simulasi di terminal kedua:

```bash
# Skenario default: uji filter + Smart Debounce (lampiran dulu -> 2,5 detik -> pertanyaan susulan)
npm run test:webhook

# Skenario kirim 2 foto berurutan + 1 pertanyaan susulan
npm run test:webhook -- --scenario=multi-photo

# Uji hanya filter (private chat, anti-loop, teks biasa)
npm run test:webhook -- --scenario=filters

# Pakai URL PDF/foto kustom dan Group ID kustom
npm run test:webhook -- --scenario=debounce --group=120363012345678901@g.us --url=https://example.com/faktur.jpg
```

---

## Build & Deploy Production

### Build TypeScript

```bash
npm run typecheck
npm run build
npm start
```

### Deploy 24/7 Gratis ke Render.com + UptimeRobot (Tetap Aktif Saat Laptop Mati)

Project ini sudah dilengkapi file `render.yaml` (region **Singapore**, runtime **Node.js 20**, health check `/health`).

1. Upload (push) folder project ke repository **GitHub** (disarankan **Private**; file `.env` otomatis diabaikan oleh `.gitignore`).
2. Login ke [Render.com](https://render.com/) memakai GitHub → klik **New + → Web Service** (atau **Blueprint**).
3. Pilih repository project Anda, pastikan pengaturan berikut:
   - **Region**: `Singapore (Southeast Asia)`
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `npm start`
   - **Instance Type**: `Free`
4. Di bagian **Environment Variables**, tambahkan variabel berikut (salin nilainya dari `.env` lokal Anda):
   - `FONNTE_TOKEN`
   - `GEMINI_API_KEY`
   - `GEMINI_MODEL` = `gemini-3.5-flash-lite`
   - `ALLOWED_GROUP_IDS` = `120363435411526752@g.us,120363430326852480@g.us`
   - `TEXT_TRIGGER_KEYWORDS` = `pajak,tanya,tax,tarif,jasa,badan,masa,PPN,PPh`
   - `DEBOUNCE_MS` = `8000`
5. Klik **Create Web Service** dan tunggu status menjadi **Live** (Anda akan mendapat URL `https://<nama-service>.onrender.com`).
6. **Agar Render Free Tier tidak pernah sleep:** Daftar gratis di [UptimeRobot.com](https://uptimerobot.com/) → **Add New Monitor** → pilih **HTTP(s)** → isi URL `https://<nama-service>.onrender.com/health` → **Monitoring Interval: 5 minutes** → **Create Monitor**.
7. Terakhir, ganti **Webhook URL** di Dashboard Fonnte menjadi `https://<nama-service>.onrender.com/webhook/fonnte` (atau hubungkan ke custom domain `tax-bot.fintax.bid` di menu **Settings → Custom Domains** Render).

### Menjalankan dengan PM2 (Disarankan untuk VPS / Server Linux)

```bash
npm install -g pm2
npm run build
pm2 start dist/index.js --name wa-tax-bot
pm2 save
pm2 startup
```

Untuk memantau log terstruktur secara real-time:

```bash
pm2 logs wa-tax-bot
```

---

## Troubleshooting

| Masalah | Penyebab Umum | Solusi |
| :--- | :--- | :--- |
| Fonnte membalas error `invalid token` | Menambahkan prefix `Bearer ` di `FONNTE_TOKEN` atau memakai Account Token | Gunakan **Device Token** murni tanpa `Bearer `. |
| Bot tidak merespons di grup | `ALLOWED_GROUP_IDS` belum mencantumkan Group ID, atau pesan berasal dari nomor bot sendiri | Cek log console untuk melihat `status` (`ignored_group_not_allowed` / `ignored_anti_loop`). |
| Pesan teks saja tidak dibalas | Memang sesuai desain: bot hanya aktif saat ada lampiran PDF/foto (dan teks susulan dalam rentang `DEBOUNCE_MS`) | Kirim lampiran PDF/foto terlebih dahulu. |
| File gagal diunduh (`download_failed`) | Ukuran file > 15 MB atau URL media Fonnte sudah kedaluwarsa/tidak dapat diakses | Pastikan server memiliki koneksi internet keluar & atur `MAX_FILE_SIZE_MB` jika diperlukan. |
| Balasan tidak terkirim padahal Gemini sukses | Gemini mendeteksi lampiran non-pajak (meme/makanan/ucapan) dan mengembalikan `[SKIP_REPLY]` | Perilaku normal (cek log `pipeline_skipped_non_tax`). |
