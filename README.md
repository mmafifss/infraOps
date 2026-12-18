# InfraOps Hub

Platform terpadu untuk **ITAM/IPAM, Monitoring & Alerting, Backup Verification, Incident & Runbook Management, serta Firewall & Security Log Audit**.

## Quickstart 5 Menit (Docker Compose)

1. Salin konfigurasi environment:
   ```bash
   cp .env.example .env
   # Ubah APP_SECRET_KEY (openssl rand -base64 32) dan SEED_ADMIN_PASSWORD
   ```
2. Jalankan seluruh stack (`db`, `app`, `worker`):
   ```bash
   docker compose -f deploy/docker-compose.yml up -d --build
   ```
3. Buka `http://localhost:3000` (API Docs OpenAPI di `/api/docs`).

## Pengembangan Lokal

```bash
pnpm install
docker compose -f deploy/docker-compose.yml up -d db
pnpm db:migrate
pnpm seed:demo
pnpm dev
```

## Verifikasi

```bash
pnpm build
pnpm typecheck
pnpm lint
pnpm test
```

## Dokumentasi Tambahan
- [Panduan Agen Metrik](agent/README.md)
- [Panduan Integrasi Log](docs/LOG_INGEST.md)
- [Panduan Operasi & Backup](docs/OPERATIONS.md)
- [Checklist Security Hardening](docs/SECURITY.md)
