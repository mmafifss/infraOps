# InfraOps Hub — Audit Menyeluruh: Missing Holes, Bug & Solusi

Dokumen ini berisi hasil audit menyeluruh terhadap codebase **InfraOps Hub** (Fase 0 s.d. Fase 5) dibandingkan dengan spesifikasi di [INFRAOPS_AGENT_PLAN.md](INFRAOPS_AGENT_PLAN.md) dan [INFRAOPS_DOCS_GLOSSARY_MODULE.md](INFRAOPS_DOCS_GLOSSARY_MODULE.md).

---

## Ringkasan Prioritas

| Prioritas | Jumlah Temuan | Fokus Utama |
|---|:-:|---|
| **P0 — Kritis (Broken / Dead / Data Risk)** | 5 | SSE tak aktif, 4 worker job tak pernah jalan, Dockerfile kurang binary (`pg_dump`/`nmap`), 2FA tanpa UI, `pnpm test` men-truncate DB dev |
| **P1 — Tinggi (Security, Audit & Core UX)** | 7 | Audit log bolong di route Fase 5, `trustProxy` off, UI API Token tak bisa pilih `assetId`/`backupJobId`, `SettingsPage` read-only, eskalasi personal tak kirim notif, `pg_dump` tiap jam, `reminders-watch` salah enum |
| **P2 — Sedang (Kelengkapan Spec & Performa)** | 7 | Tabel `alert_routes`/`change_assets`/`user_notification_prefs` tak terpakai, korelasi Change↔Insiden & auto-severity tier0/1, UI CRUD edit/delete & workflow belum lengkap, bundle JS 1.39 MB |
| **P3 — Modul & QA Belum Dikerjakan** | 2 | Modul 7 Knowledge Base & Glossary (`K-001..K-033`), 0 unit test di `apps/web` & Playwright E2E belum dijalankan di CI |

---

## P0 — Kritis (Harus Segera Diperbaiki)

### 1. SSE Real-time (`/api/v1/stream`) Tidak Pernah Mem-publish Event
- **Lokasi**: `apps/api/src/lib/sse.ts`, `apps/api/src/app.ts`, `apps/worker/src/worker.ts`, `apps/web/src/pages/OverviewPage.tsx`
- **Masalah**: `broker.publish(...)` tidak pernah dipanggil di mana pun di seluruh repo. Selain itu, `apps/worker` berjalan di proses terpisah dari `apps/api`, sehingga perubahan status monitor/alert di worker tidak pernah sampai ke `SseBroker` in-memory milik API.
- **Solusi**:
  1. Di `worker`, kirim PostgreSQL `SELECT pg_notify('infraops_events', payload_json)` setiap kali state monitor berubah atau alert dibuat/di-resolve.
  2. Di `apps/api`, buka satu dedicated `pg.Client` untuk `LISTEN infraops_events` dan teruskan ke `broker.publish(event, data)`.
  3. Panggil `broker.publish(...)` juga pada endpoint mutasi `ack`/`resolve` di `apps/api/src/routes/alerts.ts`.

### 2. Empat Worker Job Fase 5 Merupakan Dead Code (Tidak Pernah Dijadwalkan / Dipicu)
- **Lokasi**:
  - `syncEolProduct()` — `apps/worker/src/jobs/capacity-eol-watch.ts`
  - `collectNetworkDeviceBackup()` — `apps/worker/src/jobs/network-discovery-watch.ts`
  - `runNmapDiscoveryScan()` — `apps/worker/src/jobs/network-discovery-watch.ts`
  - `runIntegrationSync()` — `apps/worker/src/jobs/integration-sync.ts`
- **Masalah**: Keempat fungsi tersebut sudah ditulis dan diuji di unit test, tetapi **tidak pernah dipanggil** di `apps/worker/src/worker.ts` dan belum memiliki endpoint pemicu manual di API. Akibatnya EOL sync, SSH config backup, nmap discovery, dan Proxmox/VMware sync tidak pernah berjalan di runtime.
- **Solusi**:
  1. Daftarkan jadwal periodik di `apps/worker/src/worker.ts` (EOL sync mingguan untuk daftar produk di `assets.osProductSlug`, SSH config backup & nmap discovery & integration sync berdasarkan kolom `*_cron` masing-masing).
  2. Tambahkan endpoint trigger manual di API:
     - `POST /api/v1/lifecycle/sync-eol`
     - `POST /api/v1/network-devices/:id/backup`
     - `POST /api/v1/discovery/scans` & `POST /api/v1/discovery/scans/:id/run`
     - `POST /api/v1/integrations/:id/sync` & `POST /api/v1/integrations/:id/test`

### 3. `deploy/Dockerfile` Kekurangan Binary `pg_dump` & `nmap`, dan Volume `./backups` Tidak Di-mount
- **Lokasi**: `deploy/Dockerfile`, `deploy/docker-compose.yml`
- **Masalah**:
  - `Dockerfile` hanya menginstal `iputils` (`ping`), padahal worker memanggil `pg_dump` (`self-monitor.ts`) dan `nmap` (`network-discovery-watch.ts`). Di dalam container Docker, kedua job ini akan selalu gagal (`ENOENT`).
  - `docker-compose.yml` tidak me-mount `./backups:/app/backups` ke container `worker`, sehingga hasil `pg_dump` hilang saat container di-recreate.
  - `worker` hanya memiliki `cap_add: [NET_RAW]`, padahal ARP scan `nmap` memerlukan `NET_ADMIN`.
- **Solusi**:
  - Di `deploy/Dockerfile` stage `runtime`: `RUN apk add --no-cache iputils postgresql16-client nmap`.
  - Di `deploy/docker-compose.yml` service `worker`: tambahkan volume `- ../backups:/app/backups` dan `NET_ADMIN` pada `cap_add` (dokumentasikan implikasi keamanannya).

### 4. 2FA TOTP Tidak Memiliki UI & `require2fa` Tidak Di-enforce
- **Lokasi**: `apps/web/src/pages/LoginPage.tsx`, `apps/web/src/pages/SettingsPage.tsx`, `apps/api/src/routes/auth.ts`, `apps/api/src/routes/users.ts`
- **Masalah**:
  - Jika user mengaktifkan 2FA via API, `LoginPage.tsx` tidak mengenali error `TOTP_REQUIRED` dan tidak menampilkan input kode 6 digit / recovery code — user akan terkunci keluar dari UI.
  - `SettingsPage.tsx` tidak punya UI untuk setup/verify/disable 2FA.
  - Endpoint `POST /api/v1/auth/2fa/disable` belum dibuat.
  - Kolom `users.require2fa` tidak pernah dibaca saat login atau diizinkan diubah oleh admin di `PATCH /api/v1/users/:id`.
- **Solusi**:
  1. Di `LoginPage.tsx`: jika API mengembalikan `code === 'TOTP_REQUIRED'`, tampilkan langkah input `totpCode` / `recoveryCode`.
  2. Di `SettingsPage.tsx`: tambahkan kartu "Keamanan Akun (2FA TOTP)" yang memanggil `/api/v1/auth/2fa/setup` (tampilkan QR dari `otpauthUrl` + 8 recovery codes) dan `/verify`.
  3. Tambahkan `POST /api/v1/auth/2fa/disable` dan `require2fa` di `PATCH /api/v1/users/:id`; jika `require2fa && !totpEnabled`, arahkan user ke setup 2FA setelah login.

### 5. `pnpm test` Men-`TRUNCATE` Database Development yang Sama
- **Lokasi**: `apps/api/src/test/setup-db.ts`, `apps/worker/src/**/*.test.ts`
- **Masalah**: Semua test integrasi memakai default `postgresql://infraops:infraops@localhost:5433/infraops` — database yang sama dengan server dev lokal. Menjalankan `pnpm test` langsung menghapus tabel `users`, `assets`, dll. di environment dev.
- **Solusi**:
  - Buat database terpisah `infraops_test` (mis. lewat init script Postgres di `deploy/init-test-db.sql`) dan arahkan semua test helper ke `process.env.TEST_DATABASE_URL ?? 'postgresql://infraops:infraops@localhost:5433/infraops_test'`.
  - Atau gunakan `@testcontainers/postgresql` untuk isolasi penuh di CI/lokal.

---

## P1 — Tinggi (Keamanan, Audit & Core UX)

### 6. Audit Log Bolong di Banyak Endpoint Mutasi
- **Lokasi**:
  - `apps/api/src/routes/platform.ts`: hanya **1 dari 8** mutasi yang memanggil `audit()`
  - `apps/api/src/routes/operations.ts`: hanya **4 dari 7** mutasi
  - `apps/api/src/routes/governance.ts`: `POST /maintenance-tasks/:id/done` tanpa `audit()`
  - `apps/api/src/routes/incidents.ts`: `POST /incidents/:id/events` tanpa `audit()`
  - `apps/api/src/routes/runbooks.ts`: `DELETE /contacts/:id` tanpa `audit()`
  - `apps/api/src/routes/alerts.ts`: `POST /notification-channels/:id/test` tanpa `audit()`
- **Solusi**: Buat helper/hook Fastify `onResponse` (atau audit wrapper di setiap mutasi) agar 100% endpoint `POST`/`PUT`/`PATCH`/`DELETE` (selain ingest high-volume) tercatat di `audit_log`.

### 7. `trustProxy` Tidak Aktif di Fastify & Tidak Ada Auto-Load `.env`
- **Lokasi**: `apps/api/src/app.ts`, `apps/api/package.json`, `apps/worker/package.json`
- **Masalah**:
  - `Fastify({ logger: ... })` tidak menyetel `trustProxy: true`. Di belakang Caddy/Nginx, `request.ip` akan selalu IP reverse proxy, sehingga rate-limit global & login memblokir semua user sekaligus dan IP di `audit_log` tidak akurat.
  - Script `dev`/`start` tidak meneruskan `--env-file=../../.env`, sehingga user lokal harus mengekspor `$env:DATABASE_URL` manual di PowerShell.
- **Solusi**:
  - Tambahkan `trustProxy: true` di `buildApp()` (`apps/api/src/app.ts`).
  - Tambahkan `--env-file-if-exists=../../.env` pada script `dev` dan `start` di `apps/api/package.json` & `apps/worker/package.json`.

### 8. UI Pembuatan API Token Tidak Bisa Mengikat `assetId` atau `backupJobId`
- **Lokasi**: `apps/web/src/pages/SettingsPage.tsx`
- **Masalah**: Form "Buat Token" hanya mengirim `{ name, scope }` tanpa memilih `assetId` (wajib untuk scope `agent` dan opsional untuk `log_ingest`) maupun `backupJobId` (wajib untuk scope `backup_webhook`). Akibatnya token yang dibuat dari UI akan ditolak (`400 TOKEN_NO_ASSET` / `TOKEN_NO_JOB`). Selain itu scope `cron` dan `metrics` belum ada di dropdown UI.
- **Solusi**: Tambahkan dropdown pilih Aset (muncul saat scope `agent`/`log_ingest`) dan pilih Backup Job (muncul saat scope `backup_webhook`), serta tambahkan opsi scope `cron` dan `metrics`.

### 9. Halaman `SettingsPage.tsx` Masih Read-Only untuk Konfigurasi Sistem
- **Lokasi**: `apps/web/src/pages/SettingsPage.tsx`
- **Masalah**: Meskipun `PUT /api/v1/settings` sudah tersedia di API, UI hanya merender nilai setting secara statis tanpa form edit (admin tidak bisa mengubah `timezone`, `retention_days`, `heartbeat_url`, atau `allow_private_targets` dari UI).
- **Solusi**: Tambahkan form edit setting (khusus `admin`) dengan tombol Simpan yang memanggil `PUT /api/v1/settings`.

### 10. Eskalasi Personal On-Call Tidak Benar-Benar Mengirim Notifikasi
- **Lokasi**: `apps/worker/src/jobs/escalation-watch.ts` (baris 126–134)
- **Masalah**: Ketika step eskalasi bertarget `schedule`, worker mencari `userNotificationPrefs`, tetapi hanya mengeset `notified = true` tanpa memanggil `sendFn(...)` untuk mengirim pesan ke Telegram/email pribadi petugas on-call!
- **Solusi**: Dekripsi `telegramChatIdEnc` (gunakan bot token dari channel Telegram aktif atau env) / `emailOverride` dan panggil `sendFn(...)` + catat hasilnya ke `notification_log`. Tambahkan juga endpoint `GET/PUT /api/v1/me/notification-prefs` + tombol "Test notifikasi saya".

### 11. `runDatabaseBackup()` & `runRollupAndPrune()` Jalan Setiap Jam (Bukan Harian 03:00 WIB)
- **Lokasi**: `apps/worker/src/worker.ts` (baris 237–249)
- **Masalah**: `maintenanceTimer` menggunakan `setInterval(..., 60 * 60_000)`, sehingga `pg_dump` dan `runRollupAndPrune` dijalankan 24× sehari alih-alih 1× sehari pukul 03:00 WIB (B4 & F3). Selain itu `runDatabaseBackup()` belum menghapus file gagal 0 byte jika `pg_dump` gagal.
- **Solusi**: Simpan timestamp terakhir dijalankan (atau cek jam lokal `Asia/Jakarta === 03` + flag tanggal hari ini) agar rollup/prune & `pg_dump` berjalan tepat 1× sehari pada 03:00 WIB, dan `unlink` file output jika `pg_dump` gagal.

### 12. `reminders-watch.ts` Menyalahgunakan `source: 'firewall_review'`
- **Lokasi**: `apps/worker/src/jobs/reminders-watch.ts` (baris 31, 56, 81)
- **Masalah**: Pengingat garansi aset, lisensi software, dan jadwal maintenance memakai `source: 'firewall_review'`, mencemari filter alert firewall dan laporan audit.
- **Solusi**: Tambahkan nilai enum `'warranty'`, `'license'`, `'maintenance_task'` pada `alert_source` lewat migrasi baru dan perbarui `reminders-watch.ts`.

---

## P2 — Sedang (Kelengkapan Spec, Keamanan Lanjutan & Performa)

### 13. Tabel DB yang Sudah Dibuat Tetapi Belum Terpakai Penuh
- **`alert_routes`**: tidak dibaca oleh `sendAlertNotifications()` di `apps/worker/src/engine/alert-engine.ts` dan belum ada CRUD API.
- **`change_assets`**: tabel many-to-many untuk change multi-aset tidak pernah diisi di `POST /api/v1/changes`.
- **`user_notification_prefs`**: belum ada API `GET/PUT /api/v1/me/notification-prefs` maupun UI profil user.
- **`oncall_overrides`**: belum ada endpoint `POST /api/v1/oncall/overrides` & `DELETE` di `platform.ts`.
- **Solusi**: Lengkapi CRUD/wiring untuk 4 tabel tersebut agar tidak menjadi skema yatim.

### 14. Fitur Lintas-Modul yang Belum Terhubung
- **Korelasi Change ↔ Insiden (T-508)**: `GET /api/v1/incidents/:id` belum menampilkan daftar `changes` 24 jam sebelum `started_at` pada aset/service terkait maupun menandai `suspected_cause`.
- **Auto-eskalasi Severity untuk `tier0`/`tier1` (T-514)**: `processAlertEvent` belum mengecek apakah `assetId` menopang service `tier0`/`tier1` untuk menaikkan severity secara otomatis.
- **Tidak ada ganti password mandiri & prune `sessions` expired**: user non-admin tidak bisa mengganti password (`POST /api/v1/auth/change-password`), dan baris `sessions` yang lewat `expires_at` tidak pernah dibersihkan.
- **SSRF DNS Rebinding pada HTTP probe**: `validateProbeTarget()` dan `fetch()` di `apps/worker/src/probes/run-probe.ts` melakukan resolusi DNS dua kali terpisah (TOCTOU). Pertimbangkan `undici` custom `lookup` yang memvalidasi IP tepat saat socket connect.

### 15. Kelengkapan CRUD & Workflow di Web UI
- **Edit & Delete di Halaman Utama**: `AssetsPage`, `MonitorsPage`, `BackupsPage`, `RunbooksPage`, dan `FirewallPage` baru mendukung Create & View — belum ada aksi Edit/Delete di UI.
- **Workflow Fase 5 di UI**:
  - `OperationsHubPage.tsx`: belum ada tombol Approve / Start / Complete / Rollback pada Change, belum ada editor Postmortem blameless, dan belum ada tombol ubah status Action Item.
  - `PlatformOpsPage.tsx`: belum ada form tambah Network Device, belum ada form tambah Discovery Scan, belum ada tombol "Sync Sekarang" pada Integrasi, dan belum ada UI Escalation Policy.
  - `IncidentsPage.tsx`: belum ada tombol "Publikasikan ke Status Page" (`POST /api/v1/status-updates`) dan "Buat Postmortem" (`POST /api/v1/postmortems`).
  - `AppShell.tsx`: belum ada badge "Siapa On-Call Sekarang" di topbar (`T-518`) dan belum ada halaman viewer **Audit Log** (`/audit-logs`) padahal API `/api/v1/audit-logs` sudah siap.

### 16. Konfigurasi Observability Compose (`prometheus` & `grafana`) Belum Siap Pakai Langsung
- **Lokasi**: `deploy/docker-compose.yml`, `deploy/monitoring/prometheus.yml`
- **Masalah**: `prometheus.yml` menunjuk ke `/etc/prometheus/metrics_token` yang belum di-mount di `docker-compose.yml`, dan container `grafana` belum me-mount provisioning datasource + `grafana-dashboard.json`.
- **Solusi**: Tambahkan file `deploy/monitoring/grafana-provisioning/` (datasource Prometheus + dashboard provider) dan mount keduanya di `deploy/docker-compose.yml`.

### 17. Bundle JavaScript Frontend Besar (`1.39 MB` Single Chunk)
- **Lokasi**: `apps/web/src/main.tsx`
- **Masalah**: Semua halaman (termasuk `recharts` dan `@xyflow/react`) di-import statis di entry point, menghasilkan 1 bundle `1.39 MB` (413 KB gzip).
- **Solusi**: Gunakan `React.lazy()` + `<Suspense>` untuk route halaman berat (`ServicesPage`, `BackupsPage`, `LogsPage`, `RunbooksPage`, `OperationsHubPage`, `PlatformOpsPage`).

---

## P3 — Modul & QA yang Belum Dikerjakan

### 18. Modul 7: Dokumentasi (Knowledge Base) & Kamus Teknis (`K-001` s.d. `K-033`)
- **Lokasi Spec**: `docs/INFRAOPS_DOCS_GLOSSARY_MODULE.md` (Bagian 1–10)
- **Masalah**: Modul ini belum diimplementasikan (masih memakai `runbooks` + `runbook_versions` dari Fase 2). Fitur yang belum ada meliputi:
  - `doc_spaces`, `documents` (hierarki, review cycle, badge `STALE`), `document_versions` (immutable + diff), `document_attachments` (upload 10 MB + allowlist MIME), `document_templates`, `document_favorites`.
  - Pemindai secret otomatis saat simpan dokumen (`422 SECRET_DETECTED` + `<!-- allow-secret -->`).
  - Smart links Markdown (`[[asset:]]`, `[[ip:]]`, `[[doc:]]`, `[[term:]]`) + backlinks + lazy Mermaid.
  - `glossary_terms` + `pnpm seed:glossary` (`packages/db/seed/glossary.id.json` ≥ 120 istilah) + tooltip otomatis di dokumen (cached via ETag).
- **Solusi**: Rencanakan sebagai iterasi tersendiri (Fase 6 / Modul 7) dengan migrasi data dari `runbooks` → `documents` (`doc_type = 'runbook'`).

### 19. Cakupan Pengujian Frontend, Authz & E2E
- **Masalah**:
  - `apps/web` memiliki **0** unit/component test.
  - `e2e/smoke.spec.ts` (Playwright) belum pernah dijalankan terhadap browser lokal maupun di `.github/workflows/ci.yml`.
  - Integration test API Fase 2–5 belum seluruhnya menguji skenario otorisasi negatif (`viewer` ditolak 403, `operator` ditolak 403 pada endpoint `admin`).
- **Solusi**:
  1. Tambahkan job `e2e` (install Chromium + start built app + `npx playwright test`) di `.github/workflows/ci.yml`.
  2. Tambahkan test matrix authz (`viewer` / `operator` / `admin`) untuk endpoint Fase 2–5 di `apps/api`.
  3. Tambahkan minimal smoke component test (`@testing-library/react`) untuk komponen kritis (`DataTable`, `LoginPage`, `StatusBadge`) di `apps/web`.
