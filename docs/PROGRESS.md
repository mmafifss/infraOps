# InfraOps Hub — Progress Log

## Fase 0 — Foundation
- [x] T-001: Init monorepo pnpm, TS strict, ESLint/Prettier, Vitest, scripts
- [x] T-002: Docker Compose, Dockerfile, `.env.example`, env validation
- [x] T-003: Drizzle schema + migrasi (`users`, `sessions`, `api_tokens`, `audit_log`, `settings`)
- [x] T-004: Auth (cookie + CSRF, Argon2id, rate-limit & lockout, seed admin)
- [x] T-005: RBAC middleware (`requireRole`) + helper `audit()`
- [x] T-006: Manajemen user, Settings dasar, API token CRUD
- [ ] T-007: Web shell (dark theme, sidebar, topbar, login, komponen UI, `/dev/components`)
- [x] T-008: OpenAPI `/api/docs`, format error & pagination seragam, SSE dasar

## Fase 1 — MVP Core
- [ ] T-101: Assets CRUD + `asset_tag` auto + QR endpoint
- [ ] T-102: Subnets + IP addresses CRUD, validasi IP ∈ CIDR, utilisasi
- [ ] T-103: UI Assets & IPAM
- [ ] T-104: Import CSV aset & IP (dry-run + template)
- [ ] T-105: Migrasi monitoring + partisi 7 hari ke depan
- [ ] T-106: Worker scheduler (`SKIP LOCKED`) + probe `http/tcp/ping` + SSRF protection
- [ ] T-107: Probe `ssl`
- [ ] T-108: State machine monitor (`failure_threshold` / `recovery_threshold`)
- [ ] T-109: Migrasi alerts + alert engine (fingerprint, dedup, ack, resolve, reminder, suppress)
- [ ] T-110: Notification channels (Telegram, Discord, Email SMTP, Generic Webhook) + test send + retry
- [ ] T-111: UI Monitors, Alerts, Maintenance Windows
- [ ] T-112: Dashboard Overview (KPI, banner, SSE)
- [ ] T-113: Job rollup harian + prune partisi
- [ ] T-114: Quick search `Ctrl+K`
