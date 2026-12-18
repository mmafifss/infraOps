# InfraOps Hub — Progress Log

## Fase 0 — Foundation
- [x] T-001: Init monorepo pnpm, TS strict, ESLint/Prettier, Vitest, scripts
- [x] T-002: Docker Compose, Dockerfile, `.env.example`, env validation
- [x] T-003: Drizzle schema + migrasi (`users`, `sessions`, `api_tokens`, `audit_log`, `settings`)
- [x] T-004: Auth (cookie + CSRF, Argon2id, rate-limit & lockout, seed admin)
- [x] T-005: RBAC middleware (`requireRole`) + helper `audit()`
- [x] T-006: Manajemen user, Settings dasar, API token CRUD
- [x] T-007: Web shell (dark theme, sidebar, topbar, login, komponen UI, `/dev/components`)
- [x] T-008: OpenAPI `/api/docs`, format error & pagination seragam, SSE dasar

## Fase 1 — MVP Core
- [x] T-101: Assets CRUD + `asset_tag` auto + QR endpoint
- [x] T-102: Subnets + IP addresses CRUD, validasi IP ∈ CIDR, utilisasi
- [x] T-103: UI Assets & IPAM
- [x] T-104: Import CSV aset & IP (dry-run + template)
- [x] T-105: Migrasi monitoring + partisi 7 hari ke depan
- [x] T-106: Worker scheduler (`SKIP LOCKED`) + probe `http/tcp/ping` + SSRF protection
- [x] T-107: Probe `ssl`
- [x] T-108: State machine monitor (`failure_threshold` / `recovery_threshold`)
- [x] T-109: Migrasi alerts + alert engine (fingerprint, dedup, ack, resolve, reminder, suppress)
- [x] T-110: Notification channels (Telegram, Discord, Email SMTP, Generic Webhook) + test send + retry
- [x] T-111: UI Monitors, Alerts, Maintenance Windows
- [x] T-112: Dashboard Overview (KPI, banner, SSE)
- [x] T-113: Job rollup harian + prune partisi
- [x] T-114: Quick search `Ctrl+K`

## Fase 2 — Reliability
- [x] T-201: `metric_samples` (partisi) + `POST /metrics/push` + threshold + `agent_silent`
- [x] T-202: `agent/infraops-agent.sh` + README + unit systemd
- [x] T-203: UI Metrics di tab aset (grafik CPU/RAM/disk)
- [x] T-204: Migrasi backup + `POST /webhooks/backup` (start/finish, 0 byte -> failed)
- [x] T-205: Worker `backup-watch` (missed heartbeat + grace + timezone)
- [x] T-206: Perhitungan Backup Health Score (E) + deteksi anomali ukuran
- [x] T-207: `restore_tests` CRUD + UI Backups
- [x] T-208: Migrasi `incidents, incident_events, runbooks, runbook_versions, contacts`
- [x] T-209: CRUD insiden + timeline + konversi dari alert + auto-resolve alert
- [x] T-210: Runbook editor Markdown + versi + FTS + kontak eskalasi
- [x] T-211: Dashboard MTTR/MTTD, frekuensi downtime, kategori terbanyak
- [x] T-212: Tab Incidents/Runbooks/Backups di halaman aset + runbook terkait di detail insiden

## Fase 3 — Security & Audit
- [x] T-301: Migrasi `firewall_rules, firewall_rule_history` + CRUD
- [x] T-302: Job review firewall (H-14/H-7/H-1/expired) + workflow extend/approve/close
- [x] T-303: UI Firewall Audit + export CSV/PDF (sanitasi CSV injection)
- [x] T-304: Import daftar port terbuka (`nmap -oX` / `ss -tlnp`) & deteksi port tak tercatat
- [x] T-305: Migrasi `log_events (partisi), log_hourly_stats, log_rules` + `POST /logs/ingest`
- [x] T-306: Parser Nginx, `sshd`, UFW/iptables
- [x] T-307: Engine `log_rules` threshold + default rules
- [x] T-308: UI Logs & Security (grafik 5xx, top IP brute force, viewer monospace)
- [x] T-309: Korelasi D5 log/alert port -> firewall rule
- [x] T-310: Panduan integrasi log (`docs/LOG_INGEST.md`)

## Fase 4 — Polish & Production-Ready
- [x] T-401: Laporan eksekutif PDF/CSV
- [x] T-402: Cetak label QR (PDF A4 grid)
- [x] T-403: Lisensi software & jadwal maintenance + pengingat H-30/H-7
- [x] T-404: 2FA TOTP + kode pemulihan
- [x] T-405: Channel WhatsApp (Fonnte)
- [x] T-406: Self-monitoring (`/readyz`, heartbeat eksternal, `pg_dump` + rotasi)
- [x] T-407: Hardening (CSP/Helmet, CORS ketat, rate-limit global, CI, `SECURITY.md`)
- [x] T-408: Mobile responsiveness pass (drawer menu + viewport 390px)
- [x] T-409: Playwright e2e smoke (`e2e/smoke.spec.ts`)
- [x] T-410: Dokumentasi (`README.md`, `OPERATIONS.md`, `Caddyfile`, `nginx.conf`, `pnpm seed:demo`)

## Fase 5 — Advanced Ops & Portfolio Differentiators
- [x] T-501..T-504 (5A): Capacity OLS forecasts, `endoflife.date` sync, `lifecycle_findings` + UI
- [x] T-505..T-511 (5B): Cron monitors + `ioh-run`, Changes + approver rules, Postmortems + Action Items + UI
- [x] T-512..T-515 (5C): Service Catalog, status propagation, impact analysis & React Flow graf UI
- [x] T-516..T-519 (5D): On-call schedules (`whoIsOnCall`), escalation engine & public `/status` page
- [x] T-520..T-525 (5E): Network config backup (`ssh2` + TOFU + redaksi + diff) & nmap discovery
- [x] T-526..T-534 (5F): Proxmox & VMware adapters, Prometheus `/metrics`, Grafana, Release CI, Ansible, Terraform & `PORTFOLIO.md`
