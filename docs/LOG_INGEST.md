# Panduan Integrasi Log (`POST /api/v1/logs/ingest`)

InfraOps Hub menerima batch log JSON hingga **1 MB per request** menggunakan Bearer token dengan scope `log_ingest`.

## 1. Buat Token

Di **Pengaturan → API Tokens**, buat token dengan scope `log_ingest` dan kaitkan ke `asset_id` server terkait.

## 2. Contoh Konfigurasi Fluent Bit (`/etc/fluent-bit/fluent-bit.conf`)

```ini
[INPUT]
    Name              tail
    Path              /var/log/nginx/access.log,/var/log/auth.log
    Tag               host.logs
    Refresh_Interval  5

[OUTPUT]
    Name              http
    Match             host.logs
    Host              infraops.internal.local
    Port              443
    TLS               On
    URI               /api/v1/logs/ingest
    Format            json
    Header            Authorization Bearer ioh_log_ingest_xxxxxxxxxxxx
    Json_date_key     occurred_at
    Json_date_format  iso8601
```

## 3. Contoh Pengiriman via `curl` / `rsyslog` Script

```bash
curl -fsS -X POST "https://infraops.internal.local/api/v1/logs/ingest" \
  -H "Authorization: Bearer ioh_log_ingest_xxxxxxxxxxxx" \
  -H "Content-Type: application/json" \
  -d '{
    "lines": [
      {"raw": "Dec 18 10:00:01 web-01 sshd[123]: Failed password for root from 203.0.113.50 port 51234 ssh2"},
      {"raw": "10.10.1.25 - - [18/Dec/2026:10:02:00 +0700] \"GET /api HTTP/1.1\" 502 157 \"-\" \"curl/8.0\""}
    ]
  }'
```

Parser bawaan otomatis mengenali format **Nginx/Apache combined**, **`sshd` auth log**, dan **UFW/iptables**.
