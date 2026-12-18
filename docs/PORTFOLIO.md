# InfraOps Hub — Portfolio & Architecture Summary (`T-534`)

## Ringkasan Proyek
**InfraOps Hub** adalah platform operasi infrastruktur IT internal (modular monolith TypeScript + PostgreSQL 16 + Worker terpisah) yang menggabungkan:
1. **ITAM & IPAM**: Inventaris aset (`IOH-XXXXXX`), QR code & A4 label PDF, subnet CIDR, utilisasi IP, import CSV dry-run.
2. **Monitoring & Alerting**: Probe `http/tcp/ping/ssl` dengan proteksi SSRF, state machine anti-flapping, alert deduplication, maintenance window suppression, serta channel Telegram/Discord/Email SMTP/Webhook/Fonnte.
3. **Reliability**: Agen metrik Linux (`infraops-agent.sh`), verifikasi backup & Backup Health Score, manajemen insiden (MTTR/MTTD), runbook Markdown FTS, dan postmortem blameless + action items.
4. **Security & Audit**: Firewall audit, deteksi port tak tercatat (`ss`/`nmap`), log ingest (Nginx/SSH/UFW) + rules sliding window, 2FA TOTP, enkripsi AES-256-GCM, audit log lengkap.
5. **Advanced Ops (Fase 5)**: Proyeksi kapasitas OLS, sinkronisasi EOL (`endoflife.date`), Change Management, Service Catalog + graf dependensi React Flow, On-Call & Escalation Engine, Status Page publik `/status`, backup konfigurasi perangkat jaringan via SSH (`ssh2` + TOFU), auto-discovery, integrasi Proxmox/VMware, Prometheus `/metrics`, serta IaC Ansible/Terraform.

## Demo Script 5 Menit
1. Jalankan `docker compose -f deploy/docker-compose.yml up -d --build` dan `pnpm seed:demo`.
2. Buka `http://localhost:3000` → Overview KPIs & SSE real-time.
3. Buka **Service Catalog** (`/services`) → lihat graf dependensi React Flow.
4. Buka **Status Page Publik** (`/status`) → tampil tanpa login tanpa membocorkan IP/hostname internal.
5. Buka **On-Call & Discovery** (`/platform`) → cek jadwal on-call, diff konfigurasi jaringan, dan host discovery.
