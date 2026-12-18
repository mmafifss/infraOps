#!/usr/bin/env bash
set -euo pipefail

# InfraOps Hub Metric Agent (bash + curl)
# Required env: INFRAOPS_URL, INFRAOPS_TOKEN

if [[ -z "${INFRAOPS_URL:-}" || -z "${INFRAOPS_TOKEN:-}" ]]; then
  echo "ERROR: INFRAOPS_URL and INFRAOPS_TOKEN must be set" >&2
  exit 1
fi

# CPU % over 1 second sample from /proc/stat
read -r _ u1 n1 s1 i1 w1 q1 sq1 st1 _ < /proc/stat
sleep 1
read -r _ u2 n2 s2 i2 w2 q2 sq2 st2 _ < /proc/stat

total1=$((u1 + n1 + s1 + i1 + w1 + q1 + sq1 + st1))
total2=$((u2 + n2 + s2 + i2 + w2 + q2 + sq2 + st2))
idle1=$((i1 + w1))
idle2=$((i2 + w2))
dt=$((total2 - total1))
di=$((idle2 - idle1))
cpu_pct=$(awk -v dt="$dt" -v di="$di" 'BEGIN { if (dt <= 0) print "0.0"; else printf "%.1f", (1 - di/dt) * 100 }')

# RAM % from /proc/meminfo
ram_pct=$(awk '
  /^MemTotal:/ { total=$2 }
  /^MemAvailable:/ { avail=$2 }
  END { if (total <= 0) print "0.0"; else printf "%.1f", ((total - avail) / total) * 100 }
' /proc/meminfo)

# Disks JSON from df -P (excluding tmpfs/devtmpfs/overlay)
disks_json=$(df -P -x tmpfs -x devtmpfs -x overlay -x squashfs 2>/dev/null | awk '
  NR > 1 && $6 != "" {
    gsub(/%/, "", $5);
    if (count > 0) printf ",";
    printf "\"%s\":%.1f", $6, $5;
    count++;
  }
')
disks_json="{${disks_json}}"

load1=$(awk '{print $1}' /proc/loadavg)
uptime_seconds=$(awk '{printf "%d", $1}' /proc/uptime)
sampled_at=$(date -u +"%Y-%m-%dT%H:%M:%SZ")

payload=$(cat <<EOF
{"cpu_pct":${cpu_pct},"ram_pct":${ram_pct},"disks":${disks_json},"load1":${load1},"uptime_seconds":${uptime_seconds},"sampled_at":"${sampled_at}"}
EOF
)

curl -fsS -X POST "${INFRAOPS_URL%/}/api/v1/metrics/push" \
  -H "Authorization: Bearer ${INFRAOPS_TOKEN}" \
  -H "Content-Type: application/json" \
  -d "${payload}" > /dev/null
