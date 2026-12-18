# InfraOps Hub Metric Agent (`infraops-agent.sh`)

Skrip ringan `bash + curl` untuk mengirim metrik CPU, RAM, disk, load1, dan uptime setiap 60 detik ke InfraOps Hub.

## Instalasi (Debian/Ubuntu)

1. Buat API Token dengan scope `agent` dan kaitkan ke `asset_id` di halaman **Pengaturan -> API Tokens**.
2. Salin skrip:
   ```bash
   sudo install -m 0755 agent/infraops-agent.sh /usr/local/bin/infraops-agent.sh
   ```
3. Buat file konfigurasi `/etc/infraops-agent.env`:
   ```ini
   INFRAOPS_URL=https://infraops.internal.local
   INFRAOPS_TOKEN=ioh_agent_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
   ```
4. Pasang unit systemd timer:
   ```bash
   sudo cp agent/infraops-agent.service agent/infraops-agent.timer /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now infraops-agent.timer
   ```
