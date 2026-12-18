# Panduan Operasi InfraOps Hub (`OPERATIONS.md`)

## 1. Self-Monitoring & Dead-Man's Switch
- `GET /healthz`: liveness check API.
- `GET /readyz`: readiness check database PostgreSQL & heartbeat worker (`worker_heartbeat_at < 2 menit`).
- Isi `heartbeat_url` di **Pengaturan** dengan URL dead-man's switch eksternal (mis. https://hc-ping.com/<uuid> dari healthchecks.io). Worker akan melakukan ping setiap 60 detik.

## 2. Backup & Restore Database InfraOps Hub
Worker menjalankan `pg_dump` harian ke direktori `./backups/` dengan rotasi otomatis 14 hari.
Untuk restore manual:
```bash
psql "$DATABASE_URL" < backups/infraops-YYYY-MM-DD.sql
```

## 3. Upgrade
```bash
git pull
docker compose -f deploy/docker-compose.yml up -d --build
```
Migrasi Drizzle dijalankan otomatis oleh container `app` sebelum API start.
