# InfraOps Hub — Review, Perbaikan Spec & Plan Eksekusi untuk AI Agent

Dokumen ini menggantikan keputusan teknis yang ambigu di `blueprint` dan `technical_specification`. Jika ada konflik, **dokumen ini menang**. Bagian A = hasil review (gap yang ditemukan). Bagian B–F = spec yang sudah diperbaiki. Bagian G = daftar task untuk agent.

---

## A. Hasil Review: Gap yang Ditemukan

### A1. Kritis (bakal bikin rework / bug serius kalau dibiarkan)
| # | Gap | Dampak | Perbaikan |
|---|-----|--------|-----------|
| 1 | **Tidak ada alert engine.** Notifikasi disebut di mana-mana, tapi tak ada tabel/state machine untuk alert, dedup, ack, flapping, recovery. | Spam notifikasi / alert palsu / tidak ada "alert → incident". | Tabel `alerts`, `notification_channels`, `notification_log` + state machine (B3, D1). |
| 2 | **Alert palsu karena 1x gagal = DOWN.** | Tim kena alert tengah malam karena packet loss sesaat. | Wajib N kegagalan berturut-turut (`failure_threshold`, default 3) sebelum DOWN. |
| 3 | **RBAC baru di Fase 4, padahal auth di Fase 1.** | Retrofit permission ke semua endpoint = rewrite. | RBAC + audit log dibangun di **Fase 0**. |
| 4 | **Retensi 30–90 hari merusak laporan uptime/MTTR bulanan & tahunan.** | Uptime 90 hari tidak bisa dihitung setelah data mentah dihapus. | Tabel rollup harian `monitor_daily_stats` yang **tidak** di-prune (B4). |
| 5 | **`ip_address` UNIQUE global.** | Dua site/VLAN dengan RFC1918 yang sama (10.0.0.5) bentrok. | Tabel `subnets` + unique `(subnet_id, ip_address)`, pakai tipe `inet` (B2). |
| 6 | **Token webhook di URL** (`/webhooks/backup/:token`) bocor ke access log/reverse proxy. | Token tercuri dari log. | Token di header `Authorization: Bearer`, disimpan **hash SHA-256**, tampil sekali saat dibuat (D3). |
| 7 | **SSRF**: server melakukan HTTP check ke URL arbitrer yang diinput user. | Admin/operator bisa memindai jaringan internal/metadata cloud. | Validasi target: hanya skema http/https/tcp/icmp, blok `169.254.0.0/16` & loopback kecuali di-allow setting, timeout ketat, batas redirect (D2). |
| 8 | **`monitor_checks` mencampur uptime + CPU/RAM/disk.** Tiap check menghasilkan kolom kosong. | Skema kotor, query berat. | Pisah: `monitor_checks` (probe) vs `metric_samples` (agent push). |
| 9 | **Log di PostgreSQL + `DELETE` harian.** | Bloat & vacuum berat. | Partisi native per hari, prune = `DROP PARTITION`. |
| 10 | **Tidak ada "monitor the monitor".** Kalau InfraOps Hub mati, semua alert ikut mati diam-diam. | Kebutaan total. | Heartbeat keluar (dead-man's switch) ke layanan eksternal (healthchecks.io / URL custom) tiap menit (F3). |
| 11 | **Tidak ada audit log aplikasi** (siapa mengubah apa). Ironis untuk tool audit. | Tidak lolos audit. | Tabel `audit_log` untuk semua mutasi (Fase 0). |

### A2. Penting (fitur/aturan yang hilang)
- **Tabel hilang:** `subnets`, `licenses`, `maintenance_windows`, `maintenance_tasks` (jadwal maintenance aset), `contacts`/`vendors`, `api_tokens`, `refresh_tokens`, `audit_log`, `notification_channels`, `alerts`, `incident_events` (timeline), `settings`, `firewall_rule_history`, `restore_tests`.
- **Maintenance window / silence:** tanpa ini, maintenance terencana memicu alert palsu.
- **Definisi metrik belum ada:** rumus Uptime %, MTTR, MTTD, Backup Health Score tidak didefinisikan → agent akan mengarang. Lihat bagian E.
- **Backup "verification" hanya melaporkan sukses/gagal.** Backup yang sukses tapi tak bisa di-restore tetap bencana → tambah `restore_tests` (catatan uji restore berkala) + opsional field `checksum`.
- **Missed heartbeat butuh parser cron + grace period + timezone.** Tidak dispesifikasikan.
- **Spreadsheet existing:** tidak ada **import CSV** untuk aset/IP. Tanpa ini adopsi awal sangat berat.
- **Agen metrik tidak dispesifikasikan.** Disediakan skrip `bash + curl` (F2).
- **Firewall audit murni manual** → ada drift. Tambah workflow review (extend/close/approve) + riwayat perubahan, import opsional dari hasil `nmap`/`ss -tlnp`.
- **Timezone:** simpan UTC, tampilkan `Asia/Jakarta` (konfigurabel). Cron backup dievaluasi dalam timezone per-job.
- **Keamanan akun:** hashing Argon2id, rate-limit login, lockout, 2FA TOTP (Fase 4), secret channel (token Telegram dll.) dienkripsi AES-GCM at rest.
- **Export:** sanitasi CSV injection (awali sel `= + - @` dengan `'`).
- **WhatsApp via Baileys = tidak resmi, risiko nomor diblokir.** Jadikan opsional, default Fonnte/webhook generik; tambah **Email SMTP** & **Generic Webhook** sebagai channel.
- **Konvensi API belum ada:** format error, pagination, idempotency ingest, batas ukuran payload, OpenAPI.
- **Backup InfraOps Hub sendiri** (pg_dump terjadwal) tidak dibahas.
- **Tidak ada acceptance criteria / testing** → agent tak tahu kapan "selesai".

### A3. Inkonsistensi antar dokumen
- Blueprint menawarkan Go/Node/Python & TimescaleDB/SQLite; spec menyebut SQLite fallback. **Dua dialek DB = dua kali kerja & bug.** → **Keputusan: PostgreSQL saja.** SQLite dicoret.
- Peran `Viewer` di spec: "khusus audit/manajemen" (ambigu) → didefinisikan jelas di matriks izin (B5).
- Roadmap: QR Code ada di Fase 4, tapi `asset_tag` & endpoint-nya di Fase 1 → generate QR di Fase 1 (murah), **cetak label PDF** tetap Fase 4.
- Statistik "uptime" muncul di KPI tapi `monitor_checks` di-prune → diselesaikan oleh rollup (A1 #4).

---

## B. Spec Teknis Final (Locked Decisions)

### B1. Stack (JANGAN diganti oleh agent)
| Lapisan | Pilihan |
|---|---|
| Bahasa | TypeScript (strict) di seluruh repo |
| Backend | Node.js 22 + Fastify + Zod (validasi) + `@fastify/swagger` (OpenAPI otomatis) |
| ORM/Migrasi | Drizzle ORM + drizzle-kit (migrasi SQL ter-commit) |
| DB | PostgreSQL 16 (satu-satunya DB). Tanpa Redis. Job queue = tabel Postgres + `FOR UPDATE SKIP LOCKED` |
| Frontend | React + Vite + TypeScript + Tailwind + TanStack Query + TanStack Table + React Router |
| Realtime | SSE (`/api/v1/stream`), bukan WebSocket |
| Auth | Session cookie HTTP-only + CSRF token (UI); API token Bearer (agent/webhook) |
| Hash | Argon2id (`argon2`) |
| Test | Vitest (unit), Supertest + Testcontainers Postgres (integration), Playwright (e2e smoke, Fase 4) |
| Lint | ESLint + Prettier, `tsc --noEmit` wajib lulus |
| Deploy | Docker Compose: `app` (API + serve SPA statis) , `worker` (image sama, command beda), `db` |

> Alasan: satu bahasa = agent tidak berpindah konteks; modular monolith + worker image sama = deploy tetap sederhana. `worker` dipisah dari `app` agar restart API tidak menghentikan probe.

### B2. Skema Database Final
Konvensi: PK `uuid` (`gen_random_uuid()`), semua waktu `timestamptz` (UTC), `created_at/updated_at` di semua tabel mutable, soft-delete via `deleted_at` hanya untuk `assets` & `runbooks`.

**Identitas & keamanan**
- `users`: id, name, email (unique, lower), password_hash, role enum(`admin`,`operator`,`viewer`), is_active, failed_login_count, locked_until, totp_secret_enc (nullable), last_login_at
- `sessions`: id, user_id, token_hash, expires_at, ip, user_agent
- `api_tokens`: id, name, token_hash (unique), scope enum(`agent`,`backup_webhook`,`log_ingest`,`api`), asset_id (nullable), backup_job_id (nullable), last_used_at, revoked_at, created_by
- `audit_log`: id, actor_user_id (nullable), actor_token_id (nullable), action, entity_type, entity_id, diff jsonb, ip, at
- `settings`: key (pk), value jsonb  *(timezone, retention days, failure_threshold default, base_url, heartbeat_url, allow_private_targets)*

**ITAM / IPAM**
- `assets`: id, hostname, asset_tag (unique, format `IOH-000123`), type enum(`server`,`vm`,`router`,`switch`,`firewall`,`nas`,`workstation`,`printer`,`other`), os, location, owner_user_id, vendor, serial_number, warranty_expiry, status enum(`active`,`maintenance`,`spare`,`retired`), notes, deleted_at
- `subnets`: id, name, cidr (`cidr` type), vlan_id (int nullable), site, gateway (`inet`), notes — **unique(cidr, site)**
- `ip_addresses`: id, subnet_id, asset_id (nullable), ip_address (`inet`), status enum(`used`,`reserved`,`available`), notes — **unique(subnet_id, ip_address)**; validasi aplikasi: IP harus ∈ subnet.cidr
- `licenses`: id, asset_id (nullable), name, vendor, license_key_enc, seats, expiry_date, notes
- `maintenance_tasks`: id, asset_id, title, recurrence_cron nullable, next_due_at, last_done_at, assignee_id
- `contacts`: id, name, role, vendor, phone, email, escalation_level, notes

**Monitoring**
- `monitors`: id, asset_id, name, type enum(`http`,`ping`,`tcp`,`ssl`), target, port (nullable), expected_status (default 200-399), keyword (nullable), interval_seconds (min 30), timeout_ms, failure_threshold, recovery_threshold (default 2), is_active, ssl_expiry_date, ssl_warn_days int[] default `{30,14,7,3,1}`, current_state enum(`up`,`down`,`degraded`,`unknown`), state_since, consecutive_failures, next_run_at, locked_until (untuk job claim)
- `monitor_checks`: id, monitor_id, status, latency_ms, status_code, error, checked_at — **partisi per hari**
- `monitor_daily_stats`: monitor_id, day, checks_total, checks_up, avg_latency_ms, p95_latency_ms — **tidak di-prune**
- `metric_samples`: id, asset_id, cpu_pct, ram_pct, disk_pct (jsonb per mount: `{"/":71.2,"/data":88.0}`), load1, uptime_seconds, sampled_at — **partisi per hari**
- `maintenance_windows`: id, name, starts_at, ends_at, scope enum(`all`,`asset`,`monitor`), asset_id, monitor_id, suppress_alerts bool, created_by

**Alerting**
- `alerts`: id, source enum(`monitor`,`ssl`,`metric`,`backup`,`log_rule`,`firewall_review`), source_ref_id, asset_id, severity, fingerprint (unique per open alert), title, detail jsonb, state enum(`firing`,`acknowledged`,`resolved`,`suppressed`), first_fired_at, last_fired_at, acknowledged_by, acknowledged_at, resolved_at, incident_id (nullable)
- `notification_channels`: id, name, type enum(`telegram`,`discord`,`email`,`webhook`,`whatsapp_fonnte`), config_enc (bytea, terenkripsi), min_severity, is_active
- `notification_log`: id, alert_id, channel_id, kind enum(`firing`,`reminder`,`resolved`), status enum(`sent`,`failed`), error, sent_at
- `alert_routes`: id, match jsonb (severity/source/asset_tag), channel_id *(sederhana: jika kosong → semua channel aktif sesuai min_severity)*

**Backup**
- `backup_jobs`: id, asset_id, job_name, expected_schedule_cron, timezone, grace_minutes (default 60), min_size_bytes, max_size_bytes, size_deviation_pct (default 50), retention_note, is_active, last_expected_at
- `backup_runs`: id, job_id, status enum(`running`,`success`,`failed`), started_at, finished_at, file_size_bytes, duration_seconds, checksum (nullable), error_message, reported_at
- `restore_tests`: id, job_id, tested_at, tested_by, result enum(`ok`,`failed`), duration_seconds, notes

**Insiden**
- `incidents`: id, number (serial, tampil `INC-0042`), asset_id, title, severity, category, status enum(`open`,`investigating`,`mitigated`,`resolved`), started_at, detected_at, resolved_at, root_cause, resolution_notes, follow_up_actions, created_by, source_alert_id
- `incident_events`: id, incident_id, kind enum(`note`,`status_change`,`alert_linked`), body, author_id, at
- `runbooks`: id, asset_id (nullable), category, title, content_markdown, tags text[], updated_by, deleted_at  *(+ full-text index `tsvector`)*
- `runbook_versions`: id, runbook_id, content_markdown, edited_by, at

**Log & keamanan**
- `log_events`: id, asset_id, source enum(`nginx`,`apache`,`ssh`,`firewall`,`syslog`,`other`), level, event_type enum(`http_5xx`,`http_4xx_burst`,`brute_force`,`port_scan`,`other`), source_ip (`inet`), dest_port, status_code, message (dipotong 2 KB), occurred_at — **partisi per hari**
- `log_hourly_stats`: asset_id, hour, event_type, count, distinct_ips — **dipertahankan 1 tahun**
- `log_rules`: id, name, event_type, window_seconds, threshold, group_by enum(`asset`,`source_ip`), severity, is_active *(default: `ssh brute force 10 gagal/5 menit/IP`, `5xx > 20/menit/asset`)*

**Firewall**
- `firewall_rules`: id, asset_id, port_start, port_end, protocol, direction, source_cidr (`cidr`), service_name, owner_user_id, justification, is_temporary, created_by, review_due_date, status enum(`active`,`review_due`,`expired`,`closed`), closed_at
- `firewall_rule_history`: id, rule_id, action enum(`created`,`extended`,`approved`,`closed`,`edited`), actor_id, note, at

### B3. State Machine Alert
```
(event) -> fingerprint match open alert?
  no  -> create alert state=firing -> kirim notifikasi 'firing'
  yes -> update last_fired_at (tanpa notifikasi baru)
firing --ack--> acknowledged   (hentikan reminder)
firing/acknowledged --kondisi pulih--> resolved -> kirim 'resolved'
firing --maintenance window aktif--> suppressed (tidak kirim; otomatis firing lagi jika window selesai & masih bermasalah)
reminder: firing >60 menit tanpa ack -> kirim reminder sekali per 60 menit (maks 6x)
```
Fingerprint = `sha256(source|source_ref_id|asset_id)`.

### B4. Retensi
| Data | Mentah | Agregat |
|---|---|---|
| `monitor_checks`, `metric_samples`, `log_events` | default 30 hari (setting 7–90) | — |
| `monitor_daily_stats`, `log_hourly_stats` | — | 400 hari |
| `alerts`, `incidents`, `audit_log`, `backup_runs` | 1 tahun / tak dihapus untuk incidents | — |
Prune = job harian 03:00 WIB, `DROP` partisi lama; **rollup dihitung sebelum drop**. Job pembuat partisi 7 hari ke depan.

### B5. Matriks Izin (RBAC)
| Aksi | admin | operator | viewer |
|---|:-:|:-:|:-:|
| Lihat semua modul | ✅ | ✅ | ✅ |
| Export laporan audit | ✅ | ✅ | ✅ |
| Buat/ubah aset, IP, monitor, firewall rule, runbook | ✅ | ✅ | ❌ |
| Ack alert, buat/ubah insiden | ✅ | ✅ | ❌ |
| Hapus entitas, kelola user, channel, token, setting, retensi | ✅ | ❌ | ❌ |
| Lihat `license_key`, secret channel | ✅ | ❌ | ❌ |

---

## C. Konvensi Wajib (berlaku untuk semua task)
1. **API:** prefix `/api/v1`. Error JSON seragam: `{"error":{"code":"VALIDATION_ERROR","message":"...","details":[...]}}`. List endpoint: `?page=1&page_size=25&sort=-created_at&q=...` → `{"data":[],"meta":{"page":1,"page_size":25,"total":0}}`.
2. **Validasi:** setiap body/query lewat Zod; skema dipakai ulang untuk OpenAPI.
3. **Ingest endpoint:** body maks 1 MB, rate-limit per token, **idempotent** (header `Idempotency-Key` opsional; `log_events` dedup via hash baris + occurred_at).
4. **Tidak ada raw SQL string-concat.** Semua parameterized.
5. **Secrets** (token channel, license key) enkripsi AES-256-GCM, kunci dari env `APP_SECRET_KEY` (32 byte base64). Jangan pernah log secret/token.
6. **Setiap mutasi** menulis `audit_log` (middleware/helper `audit()`).
7. **Waktu:** simpan UTC; UI memformat dengan timezone di `settings`.
8. **Monospace** untuk IP/CIDR/port/status code/token/log (lihat design system di spec asli — **tetap berlaku**, termasuk palet warna & komponen).
9. **UI states wajib:** loading skeleton, empty state, error state di setiap halaman.
10. **Env config** divalidasi Zod saat boot; `.env.example` selalu diperbarui.

### Definition of Done (per task)
- [ ] `pnpm typecheck && pnpm lint && pnpm test` hijau
- [ ] Migrasi dibuat & bisa naik dari DB kosong (`pnpm db:migrate`)
- [ ] Endpoint baru ada di OpenAPI & memiliki ≥1 integration test (happy path + 1 error + 1 authz)
- [ ] Mutasi menulis audit log
- [ ] Halaman UI baru punya loading/empty/error state
- [ ] `docker compose up` tetap jalan; README/CHANGELOG diperbarui bila relevan
- [ ] Commit kecil, pesan format Conventional Commits (`feat(assets): ...`)

---

## D. Aturan Perilaku Penting

### D1. Monitoring & Alert
- Scheduler (di `worker`) mengambil monitor due: `WHERE is_active AND next_run_at <= now() FOR UPDATE SKIP LOCKED LIMIT n`, set `locked_until`, jalankan dengan concurrency pool (default 20), update `next_run_at = now()+interval`.
- Transisi: `up→down` setelah `failure_threshold` kegagalan berturut-turut; `down→up` setelah `recovery_threshold` sukses berturut-turut. Latency > `degraded_latency_ms` (opsional) → `degraded`.
- **SSL:** cek tiap 6 jam; alert pada ambang `ssl_warn_days` (sekali per ambang). Domain expiry lewat RDAP (opsional, Fase 4).
- **Metric threshold** default: CPU ≥90% 10 mnt, RAM ≥90% 10 mnt, disk ≥85% warn / ≥95% critical. Agen tidak lapor >5 menit = alert `agent_silent`.
- **ICMP:** pakai binary `ping` lewat `spawn` dengan argumen array (tanpa shell); container `worker` butuh `cap_add: [NET_RAW]`.

### D2. Proteksi SSRF (untuk http/tcp/ping)
Resolusi DNS lalu tolak IP loopback, link-local, metadata (`169.254.169.254`) **kecuali** `settings.allow_private_targets=true` untuk RFC1918 (default true karena tool internal) — namun **loopback & link-local selalu ditolak**. Maks redirect 3, maks body dibaca 64 KB, timeout ≤ 30 detik.

### D3. Token & Webhook
- Format token: `ioh_<scope>_<32 byte base64url>`. Simpan hash saja. Tampil sekali.
- Backup: `POST /api/v1/webhooks/backup` dengan `Authorization: Bearer <token>` (token terikat ke `backup_job_id`). Payload tambahan: `event` enum(`start`,`finish`), `checksum`, `started_at`. Event `start` membuat run `running`; `finish` menutupnya. Run `running` > 6 jam tanpa finish → `failed (timeout)`.
- Endpoint lama `:token` **tidak dibuat**.

### D4. Missed Heartbeat Backup
Worker tiap menit: hitung jadwal cron terakhir yang seharusnya sudah lewat (timezone job). Jika `now > expected + grace_minutes` dan tidak ada run `success` setelah titik itu → alert `backup_missed`.

### D5. Korelasi Antar Modul
- Halaman aset memiliki tab: Overview, IP, Monitors, Metrics, Backups, Incidents, Runbooks, Firewall, Logs.
- Tombol "Buat Insiden" di alert → pre-fill (asset, severity, started_at = first_fired_at, detected_at) + link `source_alert_id`; saat incident resolved, alert terkait boleh auto-resolved.
- Detail insiden menampilkan runbook berdasarkan `asset_id` lalu `category`.
- Log event/alert dengan `dest_port` → tautan ke `firewall_rules` aset itu yang mencakup port tsb (tampilkan owner + justification, atau "TIDAK ADA RULE TERCATAT" sebagai temuan).

---

## E. Rumus Metrik (definisi baku)
- **Uptime % (periode)** = `checks_up / checks_total × 100`, di mana check saat `maintenance_window` aktif **dikeluarkan**; periode > retensi mentah memakai `monitor_daily_stats`.
- **MTTD** = rata-rata `detected_at − started_at`. **MTTR** = rata-rata `resolved_at − started_at` (hanya insiden `resolved` dalam periode berdasar `resolved_at`).
- **Backup Health Score (0–100) per job per hari:**
  `100` jika run `success` & ukuran dalam rentang & tepat waktu; kurangi **40** jika tak ada run/missed, **30** jika `failed`, **20** jika ukuran di luar `min/max` atau menyimpang >`size_deviation_pct` dari rata-rata 7 run terakhir, **10** jika durasi >2× rata-rata, **15** jika tidak ada `restore_test` `ok` dalam 90 hari; minimum 0. **Skor global** = rata-rata skor job aktif.
- **Ukuran 0 byte** → otomatis `failed` + alert critical.

---

## F. Spesifikasi Tambahan

### F1. Import CSV
Endpoint `POST /api/v1/assets/import` & `/ip-addresses/import` (multipart). Tahap **dry-run** (`?dry_run=true`) mengembalikan baris valid/invalid per-baris; commit hanya jika user konfirmasi. Sediakan template CSV unduhan.

### F2. Agen Metrik (skrip `agent/infraops-agent.sh`)
Bash + `curl`, dipasang via cron/systemd timer tiap 60 detik. Membaca `/proc/stat`, `/proc/meminfo`, `df -P`, `/proc/loadavg`. Mengirim:
```json
POST /api/v1/metrics/push   Authorization: Bearer ioh_agent_...
{"cpu_pct":12.3,"ram_pct":64.1,"disks":{"/":71.2,"/data":88.0},"load1":0.42,"uptime_seconds":123456,"sampled_at":"2026-01-01T10:00:00Z"}
```
Sertakan `agent/README.md` + contoh unit systemd. Asset diidentifikasi dari token (`api_tokens.asset_id`).

### F3. Self-Monitoring
- `GET /healthz` (liveness) & `GET /readyz` (cek DB + worker heartbeat < 2 mnt).
- Worker mengirim ping ke `settings.heartbeat_url` tiap menit (opsional tapi **sangat disarankan**; dokumentasikan di README dengan healthchecks.io).
- Job harian `pg_dump` InfraOps Hub ke volume `./backups` + rotasi 14 hari.

### F4. Konfigurasi Nginx/HTTPS
Sertakan contoh `deploy/Caddyfile` (auto-HTTPS) atau `deploy/nginx.conf`; cookie `Secure`+`SameSite=Lax`.

---

## G. Plan Eksekusi untuk AI Agent

### Cara Kerja Agent (baca dulu)
1. Kerjakan task **berurutan sesuai ID**; jangan loncat. Cek kolom *Depends*.
2. Satu task = satu branch/commit-set kecil. Setelah selesai, jalankan Definition of Done (bagian C).
3. Jangan mengganti stack (B1) atau mengubah skema tanpa migrasi baru.
4. Bila spec ambigu → pilih opsi paling sederhana yang konsisten dengan dokumen ini, catat di `docs/DECISIONS.md` (1–3 baris), lanjut.
5. Jangan menambah fitur di luar task. Ide tambahan → `docs/BACKLOG.md`.
6. Setelah tiap fase, update `docs/PROGRESS.md` (checklist task + catatan masalah).

### Struktur Repo
```
infraops-hub/
├─ apps/
│  ├─ api/        # Fastify (routes, services, db, auth)
│  ├─ worker/     # scheduler, jobs (probe, backup-watch, prune, notify)
│  └─ web/        # React + Vite
├─ packages/
│  ├─ shared/     # Zod schemas, tipe, util (cron, cidr, rumus metrik)
│  └─ db/         # Drizzle schema + migrasi
├─ agent/         # infraops-agent.sh + README
├─ deploy/        # docker-compose.yml, Dockerfile, Caddyfile
├─ docs/          # PROGRESS.md, DECISIONS.md, BACKLOG.md, API.md
└─ .env.example
```
Package manager: **pnpm workspaces**.

---

### FASE 0 — Foundation (target: login jalan, RBAC & audit siap)
| ID | Task | Depends | Acceptance |
|---|---|---|---|
| T-001 | Init monorepo pnpm, TS strict, ESLint/Prettier, Vitest, scripts `typecheck/lint/test/db:migrate` | — | Semua script jalan di repo kosong |
| T-002 | `deploy/docker-compose.yml` (`db`,`app`,`worker`) + Dockerfile multi-stage + `.env.example` + validasi env Zod | T-001 | `docker compose up` → `GET /healthz` 200 |
| T-003 | Drizzle schema + migrasi: `users, sessions, api_tokens, audit_log, settings` | T-002 | Migrasi naik dari DB kosong |
| T-004 | Auth: login/logout, sesi cookie + CSRF, Argon2id, rate-limit & lockout (5 gagal → 15 mnt), seed admin dari env pada boot pertama | T-003 | Test: login sukses/gagal/lockout |
| T-005 | RBAC middleware (`requireRole`) sesuai matriks B5 + helper `audit()` | T-004 | Test authz: viewer ditolak pada mutasi |
| T-006 | Manajemen user (admin) + halaman Settings dasar + API token CRUD (hash, tampil sekali, revoke) | T-005 | Token tidak bisa dibaca ulang |
| T-007 | Web shell: tema dark default + token warna design system, sidebar collapsible, topbar, halaman Login, komponen: StatusBadge, KpiCard, DataTable (search/sort/paging/slide-over), Toast, AlertBanner | T-004 | Storybook/halaman `/dev/components` menampilkan semua komponen |
| T-008 | OpenAPI di `/api/docs`, format error & pagination seragam, SSE endpoint dasar | T-005 | Skema error konsisten di semua route |

### FASE 1 — MVP Core (aset, IPAM, monitoring, alert)
| ID | Task | Depends | Acceptance |
|---|---|---|---|
| T-101 | Migrasi + CRUD `assets` (soft-delete, filter tipe/status/lokasi/owner), `asset_tag` auto, endpoint QR (PNG/SVG) | T-008 | Test CRUD + QR terunduh |
| T-102 | `subnets` + `ip_addresses` CRUD, validasi IP ∈ CIDR, deteksi duplikat, tampilan utilisasi subnet (% terpakai) & peta IP | T-101 | Test: IP di luar subnet ditolak; duplikat per-subnet ditolak |
| T-103 | UI Assets & IPAM (tabel padat, drawer detail asset dengan tab) | T-102, T-007 | Halaman lengkap dengan 3 state |
| T-104 | Import CSV aset & IP dengan dry-run + template | T-102 | Baris invalid dilaporkan per-baris |
| T-105 | Migrasi monitoring: `monitors, monitor_checks (partisi), monitor_daily_stats, maintenance_windows` + job pembuat partisi | T-101 | Partisi 7 hari ke depan terbentuk |
| T-106 | Worker scheduler (claim `SKIP LOCKED`, pool concurrency) + probe `http/tcp/ping` dengan proteksi SSRF (D2) | T-105 | Test dengan server dummy: up/down/timeout |
| T-107 | Probe `ssl` (sisa hari, issuer, chain error) | T-106 | Test dengan sertifikat self-signed kedaluwarsa |
| T-108 | State machine monitor (threshold fail/recovery, `consecutive_failures`) | T-106 | Test: 1 gagal ≠ down; 3 gagal = down; 2 sukses = up |
| T-109 | Migrasi `alerts, notification_channels, notification_log, alert_routes` + **alert engine** (B3: fingerprint, dedup, ack, resolve, reminder, suppress by maintenance) | T-108 | Test tiap transisi state |
| T-110 | Channel Telegram, Discord, Email SMTP, Generic Webhook (+ tombol "Test kirim"), config terenkripsi, retry 3× backoff, tulis `notification_log` | T-109 | Test dengan mock HTTP; secret tak pernah muncul di respons |
| T-111 | UI Monitors (CRUD, detail dengan grafik latency, riwayat check), UI Alerts (list, ack, filter), UI Maintenance Windows | T-109, T-007 | E2E manual: buat monitor → matikan target → alert muncul & terkirim |
| T-112 | Dashboard Overview: KPI (monitor up/down, SSL expiring, alert aktif, uptime 30 hari), banner insiden kritis, SSE real-time | T-111 | KPI sesuai rumus E |
| T-113 | Job rollup harian + prune (B4) | T-105 | Test: rollup benar sebelum partisi di-drop |
| T-114 | Quick search `Ctrl+K` (hostname, IP, runbook placeholder) | T-103 | Lompat ke detail aset dari hasil |

**Gate Fase 1:** seluruh DoD hijau; skenario demo: tambah server+IP → buat monitor HTTP → matikan layanan → notifikasi Telegram diterima → hidupkan → notifikasi recovery.

### FASE 2 — Reliability (metrik agen, backup, insiden, runbook)
| ID | Task | Depends | Acceptance |
|---|---|---|---|
| T-201 | `metric_samples` (partisi) + `POST /metrics/push` (token agent) + rule threshold CPU/RAM/disk + alert `agent_silent` | T-109 | Test ingest + trigger alert |
| T-202 | `agent/infraops-agent.sh` + README + unit systemd | T-201 | Dijalankan di container Debian, data masuk |
| T-203 | UI Metrics di tab aset (grafik CPU/RAM/disk) | T-201 | Grafik 24 jam / 7 hari |
| T-204 | Migrasi backup + `POST /webhooks/backup` (start/finish, token ter-hash, validasi payload, 0 byte → failed) | T-109 | Test event start→finish & timeout run |
| T-205 | Worker `backup-watch` (D4: missed heartbeat + grace + timezone) | T-204 | Test dengan jam yang dimajukan (fake timers) |
| T-206 | Perhitungan Backup Health Score (E) + deteksi anomali ukuran | T-204 | Test tabel kasus skor |
| T-207 | `restore_tests` CRUD + UI Backups (skor, tren ukuran, riwayat run, tombol "Catat uji restore", contoh skrip cron untuk copy-paste) | T-206 | UI menampilkan skor harian |
| T-208 | Migrasi `incidents, incident_events, runbooks, runbook_versions, contacts` | T-101 | — |
| T-209 | CRUD insiden + timeline + konversi dari alert (D5) + auto-resolve alert | T-208, T-109 | Test: alert→incident pre-fill benar |
| T-210 | Runbook: editor Markdown (preview), versi, full-text search, tautan ke aset/kategori; kontak eskalasi | T-208 | Pencarian menemukan isi runbook |
| T-211 | Dashboard MTTR/MTTD, frekuensi downtime, kategori terbanyak (rumus E) | T-209 | Angka cocok dengan data seed |
| T-212 | Tab Incidents/Runbooks/Backups di halaman aset + runbook terkait di detail insiden | T-210 | — |

**Gate Fase 2:** skenario demo backup: kirim webhook sukses→skor 100; hentikan cron→alert missed muncul; konversi alert jadi insiden→tutup→MTTR terhitung.

### FASE 3 — Security & Audit
| ID | Task | Depends | Acceptance |
|---|---|---|---|
| T-301 | Migrasi `firewall_rules, firewall_rule_history` + CRUD (owner, justification, review_due_date wajib untuk temporary) | T-101 | Test validasi wajib |
| T-302 | Job review firewall: H-14/H-7/H-1/lewat jatuh tempo → alert; workflow `extend/approve/close` + riwayat | T-301, T-109 | Test transisi status |
| T-303 | UI Firewall Audit + export CSV/PDF (sanitasi CSV injection) | T-301 | File terbuka valid |
| T-304 | Import opsional daftar port terbuka (hasil `nmap -oX` / `ss -tlnp`) → bandingkan dengan katalog, tandai **"port terbuka tak tercatat"** | T-301 | Test dengan sampel file |
| T-305 | Migrasi `log_events (partisi), log_hourly_stats, log_rules` + `POST /logs/ingest` (batch, dedup, batas 1 MB, token `log_ingest`) | T-109 | Test batch 1000 baris |
| T-306 | Parser Nginx combined, `sshd` auth log (Failed/Accepted password), UFW/iptables log → `event_type` | T-305 | Unit test dengan sampel nyata per format |
| T-307 | Engine `log_rules` threshold (sliding window per asset/IP) → alert keamanan; default rules (B2) | T-306 | Test: 10 gagal SSH / 5 menit → alert |
| T-308 | UI Logs & Security: grafik 5xx per jam, top IP brute force, viewer monospace dengan highlight, filter | T-306 | Filter+paging jalan |
| T-309 | Korelasi D5: dari log/alert dengan port → lihat firewall rule (atau temuan "tidak tercatat") | T-308, T-301 | Tautan muncul di drawer |
| T-310 | Panduan integrasi log (`docs/LOG_INGEST.md`): contoh fluent-bit & rsyslog | T-305 | Contoh konfigurasi teruji |

### FASE 4 — Polish & Production-Ready
| ID | Task | Depends | Acceptance |
|---|---|---|---|
| T-401 | Laporan eksekutif PDF/CSV (uptime, MTTR, backup score, SSL/garansi akan habis, firewall review) | T-211, T-303 | PDF 1–3 halaman tergenerate |
| T-402 | Cetak label QR (PDF A4 grid, ukuran label konfigurabel) | T-101 | PDF memuat QR terbaca |
| T-403 | Lisensi software & jadwal maintenance + pengingat (garansi/lisensi/maintenance) | T-109 | Alert pengingat H-30/H-7 |
| T-404 | 2FA TOTP (opsional per user, wajib bisa di-enforce admin) + kode pemulihan | T-004 | Test enroll/verify |
| T-405 | Channel WhatsApp (Fonnte) — opsional | T-110 | Mock test |
| T-406 | Self-monitoring: `/readyz`, heartbeat eksternal, job `pg_dump` + rotasi (F3) | T-113 | Dokumentasi + test readyz |
| T-407 | Hardening: header keamanan (CSP), CORS ketat, rate-limit global, `npm audit`/Trivy di CI, batas ukuran upload | T-008 | Checklist hardening di `docs/SECURITY.md` |
| T-408 | Mobile responsiveness pass (halaman Overview, Alerts, Incidents, ack/resolve dari ponsel) | T-111 | Uji viewport 390px |
| T-409 | Playwright e2e smoke (login, buat aset, buat monitor, ack alert, buat insiden) | T-408 | CI hijau |
| T-410 | Dokumentasi: README (quickstart 5 menit), `docs/OPERATIONS.md` (backup/restore InfraOps, upgrade), Caddyfile/nginx contoh, seed demo (`pnpm seed:demo`) | semua | Orang baru bisa deploy <15 menit |

---

## H. Template Prompt untuk Agent (copy-paste)
**Mulai sesi:**
> Baca `INFRAOPS_AGENT_PLAN.md` sepenuhnya, lalu `docs/PROGRESS.md`. Kerjakan task berikutnya yang belum selesai secara berurutan. Ikuti Konvensi (bagian C), Locked Decisions (B1), dan Definition of Done. Jika selesai, perbarui `docs/PROGRESS.md`, commit, lalu berhenti dan laporkan ringkas apa yang dikerjakan + hal yang perlu keputusan manusia.

**Task spesifik:**
> Kerjakan task **T-xxx** dari `INFRAOPS_AGENT_PLAN.md`. Tulis test dulu bila memungkinkan. Jangan menyentuh task lain. Tunjukkan output `pnpm typecheck && pnpm lint && pnpm test` di akhir.

**Review fase:**
> Audit implementasi Fase N terhadap Gate Fase N dan bagian B–E. Daftar penyimpangan, bug keamanan (SSRF, authz, secret leak), dan test yang kurang. Jangan ubah kode — hanya laporan.

---

## I. Risiko & Keputusan yang Perlu Konfirmasi Manusia
1. **Skala:** asumsi ≤ ~200 monitor & ≤ ~50 server pengirim log. Di atas itu, ingest log perlu dipisah/di-batch lebih agresif.
2. **Single-tenant** (satu organisasi). Multi-tenant sengaja tidak dikerjakan.
3. **Mau SQLite?** Dicoret demi kesederhanaan. Konfirmasi jika memang wajib.
4. **Bahasa UI:** default Indonesia + Inggris istilah teknis? Jika ingin i18n, tambahkan sejak T-007 (react-i18next).
5. **WhatsApp:** pakai Fonnte (berbayar/resmi-ish) atau lewati dulu.
6. **Probe dari satu lokasi** → "down" bisa karena jaringan InfraOps Hub sendiri. Multi-probe di luar scope; heartbeat eksternal (F3) memitigasi sebagian.
