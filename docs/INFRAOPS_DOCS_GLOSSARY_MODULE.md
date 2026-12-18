# InfraOps Hub — Modul 7: Dokumentasi (Knowledge Base) & Kamus Teknis

Addendum untuk `INFRAOPS_AGENT_PLAN.md`. Semua konvensi di sana (stack B1, konvensi C, Definition of Done, RBAC B5, audit log) **tetap berlaku**. Jika ada konflik, file ini menang **hanya untuk modul ini**.

---

## 1. Tujuan & Masalah yang Diselesaikan

| Masalah | Solusi |
|---|---|
| Pengetahuan tersebar di grup chat, Google Docs, kepala orang | Satu wiki internal yang terhubung langsung ke aset, alert, dan insiden |
| Dokumen basi (IP/prosedur sudah berubah, dokumen tidak) | Siklus review: dokumen punya owner + tanggal review, otomatis alert jika kedaluwarsa |
| Anggota baru/junior tidak paham singkatan (VLAN, CIDR, RPO, MTTR, SSRF...) | Kamus teknis dengan tooltip otomatis di dalam dokumen |
| Password/token tidak sengaja ditulis di runbook | Pemindai secret saat simpan |
| Runbook terpisah dari dokumentasi lain | **Runbook = salah satu tipe dokumen** (tidak ada tabel terpisah) |

---

## 2. Keputusan Desain (Locked)

1. **Runbook digabung ke `documents`.** Tabel `runbooks` & `runbook_versions` di plan utama **tidak dibuat**; diganti tabel di bagian 3. Task T-208 dan T-210 di plan utama **digantikan** oleh task K-xxx di bagian 8. Tabel `incidents`, `incident_events`, `contacts` tetap sesuai plan utama.
2. **Format konten: Markdown** (GFM) + blok diagram **Mermaid**. Tanpa WYSIWYG berat (menjaga bundle ringan & konten portabel).
3. **Penyimpanan lampiran:** file di volume Docker `./data/uploads`, metadata di DB. Tanpa S3.
4. **Pencarian:** PostgreSQL full-text (`tsvector`, konfigurasi `simple` agar istilah teknis/IP tidak di-stem) + `pg_trgm` untuk pencarian fuzzy judul/istilah.
5. **Kamus bersifat global** (satu daftar istilah untuk seluruh aplikasi), bukan per-dokumen.
6. **Konten dokumen = data tidak tepercaya.** Render Markdown dengan sanitasi (tanpa HTML mentah, tanpa `<script>`), link eksternal `rel="noopener noreferrer"`.

---

## 3. Skema Database

Konvensi sama dengan plan utama (uuid, timestamptz UTC, `updated_at`).

**Dokumentasi**
- `doc_spaces`: id, name, slug (unique), description, icon, sort_order  
  *(seed: `Runbooks`, `SOP & Kebijakan`, `Jaringan & Topologi`, `Vendor & Kontak`, `Panduan Teknis`, `Postmortem`)*
- `documents`: id, space_id, parent_id (nullable, untuk hierarki), title, slug (unique per space), doc_type enum(`runbook`,`sop`,`topology`,`howto`,`vendor`,`postmortem`,`general`), status enum(`draft`,`published`,`archived`), content_markdown, summary (maks 280 karakter), tags text[], owner_user_id, review_interval_days (nullable, default 180), next_review_at, last_reviewed_at, current_version int, `search_vector` tsvector (generated), deleted_at
- `document_versions`: id, document_id, version, title, content_markdown, edited_by, change_note, at — **immutable**
- `document_asset_links`: document_id, asset_id — tautan dokumen ↔ aset (banyak-ke-banyak)
- `document_category_links`: document_id, category text — dipakai untuk saran runbook di insiden (cocok dengan `incidents.category`)
- `document_attachments`: id, document_id, filename, mime, size_bytes, sha256, storage_path, uploaded_by, at — batas 10 MB/file; mime allowlist: `image/png`, `image/jpeg`, `image/webp`, `application/pdf`, `text/plain`
- `document_templates`: id, name, doc_type, content_markdown, is_builtin
- `document_favorites`: user_id, document_id

**Kamus**
- `glossary_terms`: id, term (unique, case-insensitive; mis. `VLAN`), expansion (kepanjangan, nullable; mis. `Virtual Local Area Network`), definition_id (Bahasa Indonesia, wajib, maks 600 karakter), term_en (padanan Inggris, nullable), category enum(`network`,`security`,`server`,`storage_backup`,`monitoring`,`incident_mgmt`,`database`,`cloud_virtualization`,`general`), aliases text[] (mis. `{"vlan","v-lan"}`), example (nullable), see_also uuid[] (term terkait), auto_link bool default true, created_by, updated_at
- Index: trigram pada `term` & `aliases`; `tsvector` pada `term + expansion + definition_id`.

---

## 4. Aturan Perilaku

### 4.1 Siklus Review Dokumen
- `next_review_at = last_reviewed_at + review_interval_days` (default 180 hari; runbook default 90 hari; `topology` 90 hari).
- Tombol **"Tandai sudah direview"** (operator/admin) → set `last_reviewed_at = now()`, hitung ulang `next_review_at`, buat versi baru **hanya jika** konten berubah.
- Worker harian: dokumen `published` dengan `next_review_at` ≤ 14 hari → alert `source = doc_review` (severity `low`) ke owner; lewat jatuh tempo → badge **STALE** di daftar & halaman dokumen. Memakai alert engine yang sama (T-109); fingerprint per dokumen.
- Dokumen tanpa owner → owner default = pembuat.

### 4.2 Versi
- Setiap simpan yang mengubah `title`/`content_markdown` membuat baris `document_versions`.
- UI: riwayat versi + **diff** (side-by-side atau inline, pustaka `diff`), tombol "Pulihkan versi ini" (membuat versi baru, bukan menimpa riwayat).
- Edit konkuren: optimistic locking via `current_version`; jika berbeda, API balas `409 CONFLICT` + versi terbaru; UI menawarkan diff manual.

### 4.3 Pemindai Secret (wajib)
Saat simpan dokumen, jalankan regex deteksi pada konten (di luar kode contoh yang diberi penanda `<!-- allow-secret -->` di baris sebelumnya):
- private key (`-----BEGIN ... PRIVATE KEY-----`), token `ioh_*`, `AKIA[0-9A-Z]{16}`, token Telegram (`\d{8,10}:[A-Za-z0-9_-]{35}`), pola `password\s*[:=]\s*\S+`, connection string `://user:pass@`.
- Perilaku: **tolak simpan** dengan `422 SECRET_DETECTED` + daftar nomor baris (nilai secret **tidak** dikembalikan/di-log). Admin dapat override per-dokumen dengan menambahkan penanda `allow-secret`. Event override ditulis ke `audit_log`.

### 4.4 Tautan Pintar di Markdown
- `[[asset:hostname]]` → tautan ke halaman aset (ditampilkan dengan StatusBadge live).
- `[[ip:10.0.0.5]]` → tautan ke IP di IPAM.
- `[[doc:slug]]` → tautan ke dokumen lain; **backlinks** ditampilkan di bagian bawah dokumen target.
- `[[term:VLAN]]` → paksa tooltip kamus.
- Tautan yang tidak ditemukan dirender merah dengan tooltip "tidak ditemukan" (tidak error).

### 4.5 Tooltip Kamus Otomatis
- Saat render dokumen, istilah di `glossary_terms` (`term` + `aliases`, `auto_link=true`) yang muncul sebagai **kata utuh** diberi `<abbr>`/tooltip berisi `expansion` + definisi singkat (80 karakter) + tautan "Lihat detail".
- **Hanya kemunculan pertama per dokumen**; **lewati** isi code block, inline code, heading, dan tautan.
- Case-sensitive untuk singkatan ≤ 4 huruf kapital (hindari `IP` ≠ `ip` di kode, atau kata umum `DNS` vs `dns` boleh keduanya — aturan: cocokkan persis kapitalisasi `term` bila `term` seluruhnya huruf kapital).
- Pengguna dapat mematikan tooltip (preferensi per user, disimpan di `localStorage` + `users.preferences jsonb`).
- Pemrosesan dilakukan **di klien** dengan daftar istilah yang di-cache (ETag), bukan di server, agar konten tersimpan tetap Markdown murni.

### 4.6 Rekomendasi Runbook Kontekstual
- Detail insiden/alert menampilkan dokumen `doc_type=runbook` dengan urutan prioritas: (1) tertaut ke `asset_id` tersebut, (2) cocok `category`, (3) hasil pencarian judul vs `alert.title`. Maks 5 hasil. Dokumen `STALE` diberi tanda peringatan.

### 4.7 Template Bawaan (`is_builtin=true`, tidak bisa dihapus)
- **Runbook:** Gejala · Dampak · Prasyarat · Langkah diagnosis · Langkah perbaikan · Verifikasi pemulihan · Rollback · Eskalasi (tautkan kontak) · Riwayat.
- **SOP:** Tujuan · Ruang lingkup · Peran · Prosedur · Kontrol & bukti audit.
- **Postmortem (blameless):** Ringkasan · Linimasa · Dampak · Akar masalah · Yang berjalan baik · Yang perlu diperbaiki · Action items (owner + tenggat).
- **Topologi jaringan:** Ringkasan · Diagram (Mermaid) · Tabel VLAN/subnet · Titik kritis · Kontak ISP.
- **Onboarding server baru:** checklist (daftarkan aset, IP, monitor, backup job, agent, firewall rule).
- Tombol "Buat postmortem" di insiden `resolved` severity ≥ high → pre-fill linimasa dari `incident_events`.

### 4.8 Ekspor & Cetak
- Ekspor satu dokumen: `.md`, PDF (stylesheet print bersih). Ekspor satu space: ZIP berisi `.md` (struktur folder sesuai hierarki) — berguna sebagai cadangan di luar aplikasi.
- Sanitasi nama file; lampiran disertakan di folder `attachments/`.

---

## 5. Kontrak API

| Method | Endpoint | Izin | Catatan |
|---|---|---|---|
| GET | `/api/v1/doc-spaces` | semua | |
| GET | `/api/v1/documents` | semua | filter `space`, `type`, `status`, `tag`, `asset_id`, `stale=true`, `q` |
| POST | `/api/v1/documents` | operator+ | body: title, space_id, doc_type, content_markdown, template_id? |
| GET | `/api/v1/documents/:id` | semua | termasuk `backlinks`, `linked_assets` |
| PATCH | `/api/v1/documents/:id` | operator+ | wajib `expected_version` (optimistic lock), `change_note` opsional |
| DELETE | `/api/v1/documents/:id` | admin | soft-delete |
| GET | `/api/v1/documents/:id/versions` & `/versions/:v` & `/diff?from=&to=` | semua | |
| POST | `/api/v1/documents/:id/restore/:v` | operator+ | |
| POST | `/api/v1/documents/:id/reviewed` | operator+ | tandai direview |
| POST/DELETE | `/api/v1/documents/:id/attachments` | operator+ (hapus: admin) | multipart, 10 MB |
| GET | `/api/v1/documents/:id/export?format=md\|pdf` | semua | |
| GET | `/api/v1/doc-spaces/:id/export` | semua | ZIP |
| GET | `/api/v1/search?q=` | semua | gabungan asset, IP, dokumen, istilah (untuk `Ctrl+K`) |
| GET | `/api/v1/glossary` | semua | `?q=&category=&letter=A`; mendukung `ETag` |
| GET | `/api/v1/glossary/:id` | semua | |
| POST/PATCH | `/api/v1/glossary` / `/:id` | operator+ | validasi term unik, `see_also` valid |
| DELETE | `/api/v1/glossary/:id` | admin | |
| POST | `/api/v1/glossary/import?dry_run=` | admin | CSV/JSON; dry-run per-baris |
| GET | `/api/v1/glossary/export?format=csv\|json` | semua | |

Semua mutasi → `audit_log`. Error & pagination mengikuti konvensi C-1 plan utama.

---

## 6. Spesifikasi UI

Gunakan design system & komponen dari plan utama (dark mode default, monospace untuk teknis). Tambah item sidebar: **Docs** (di bawah Incidents) dan **Glossary**.

**Halaman Docs**
- Kiri: pohon space → folder → dokumen (collapsible). Kanan: daftar dokumen (DataTable: judul, tipe, status, owner, review due, STALE badge).
- Detail dokumen: breadcrumb, metadata (owner, status, versi, review due), panel kanan "Aset terkait / Backlinks / Lampiran", mode **Baca** (default) & mode **Edit** (split: editor Markdown | preview langsung), toolbar sisipan (`[[asset:]]`, tabel, Mermaid, code block, callout `> [!WARNING]`), tombol salin di setiap code block, daftar isi otomatis dari heading.
- Autosave draft lokal (`localStorage`) untuk mencegah kehilangan; simpan resmi lewat tombol (membuat versi).
- Viewer: hanya mode baca.

**Halaman Glossary**
- Indeks huruf A–Z, kolom pencarian (instan), filter kategori. Kartu istilah: **term** (monospace) · kepanjangan · definisi · padanan EN · contoh · "Lihat juga" · "Dipakai di N dokumen".
- Tombol "Tambah istilah" (operator+), form dengan pratinjau tooltip.
- Dari tooltip di dokumen → tautan langsung ke kartu istilah.

**Quick Search (`Ctrl+K`)**: hasil dikelompokkan (Aset, IP, Dokumen, Istilah). Mengetik istilah menampilkan definisi singkat langsung di hasil.

**Empty state** menawarkan "Mulai dari template" (bukan layar kosong).

---

## 7. Seed Kamus Awal (wajib dimuat lewat `pnpm seed:glossary`, idempoten)

Simpan sebagai `packages/db/seed/glossary.id.json` dengan field sesuai tabel. Daftar awal (agent menulis lengkap `definition_id` maks 600 karakter, ringkas, akurat, bahasa Indonesia):

| Kategori | Istilah |
|---|---|
| network | IP Address, IPv4, IPv6, CIDR, Subnet, Subnet Mask, VLAN, Gateway, DNS, DHCP, NAT, Port, ICMP, Ping, TCP, UDP, Latency, Bandwidth, Packet Loss, VPN, Load Balancer, Reverse Proxy, BGP, OSPF, MTU |
| security | Firewall, Brute Force, Port Scan, SSRF, CSRF, XSS, SQL Injection, TLS, SSL, Certificate, CA, 2FA, TOTP, RBAC, Least Privilege, Hardening, CVE, Zero Trust, Audit Trail |
| server | Server, VM, Hypervisor, Container, Docker, Cron, Cronjob, Systemd, SSH, Daemon, Load Average, Swap, Inode, Uptime, Reboot |
| storage_backup | Backup, Restore, RPO, RTO, Full Backup, Incremental, Differential, Snapshot, Retention, Checksum, NAS, RAID, 3-2-1 Rule, Backup Verification |
| monitoring | Health Check, Heartbeat, Threshold, Alert, Flapping, False Positive, Uptime %, SLA, SLO, SLI, Metric, Agent, Webhook, Dead Man's Switch, Latency p95 |
| incident_mgmt | Incident, Severity, MTTD, MTTR, MTBF, Postmortem, Blameless, Root Cause, Runbook, SOP, Escalation, On-call, Change Management, Maintenance Window, Downtime |
| database | PostgreSQL, Replication, Index, Migration, Vacuum, Partition, Failover, Connection Pool |
| cloud_virtualization | IaaS, PaaS, SaaS, Availability Zone, Object Storage, Reverse Tunnel |
| general | ITAM, IPAM, Asset Tag, Warranty, EOL, EOS, License, Idempotent, API, Token |

Aturan kualitas seed: setiap istilah punya `definition_id`, `expansion` bila singkatan, minimal 1 `see_also` (mis. RPO ↔ RTO ↔ Backup; MTTR ↔ MTTD ↔ Incident), dan `example` bila relevan dengan konteks InfraOps (mis. contoh CIDR `10.10.20.0/24`).

Entri contoh format:
```json
{
  "term": "RPO",
  "expansion": "Recovery Point Objective",
  "definition_id": "Batas maksimum kehilangan data yang dapat diterima, diukur dalam waktu. RPO 24 jam berarti backup harus ada minimal sekali sehari agar data yang hilang tak lebih dari sehari.",
  "term_en": "Recovery Point Objective",
  "category": "storage_backup",
  "aliases": [],
  "example": "Backup database berjalan 02:00 setiap hari → RPO efektif ≈ 24 jam.",
  "see_also": ["RTO", "Backup", "Retention"]
}
```
(`see_also` di file seed memakai nama `term`; seed loader me-resolve ke uuid.)

---

## 8. Task untuk AI Agent

Format sama dengan plan utama (ID, depends, acceptance). Fase mengikuti plan utama.

### Fase 2 (menggantikan T-208 & T-210)
| ID | Task | Depends | Acceptance |
|---|---|---|---|
| K-001 | Migrasi: `doc_spaces, documents, document_versions, document_asset_links, document_category_links, document_attachments, document_templates, document_favorites` + index FTS (`simple`) & trigram; seed space & template bawaan | T-101, T-008 | Migrasi naik dari DB kosong; seed idempoten |
| K-002 | CRUD dokumen (create/read/update/soft-delete), hierarki parent, slug unik, versi otomatis, optimistic locking `409` | K-001 | Test: edit dengan `expected_version` usang → 409; versi bertambah |
| K-003 | Pemindai secret (4.3) + test regex (positif & negatif, termasuk penanda `allow-secret`) | K-002 | Secret tidak pernah muncul di respons/log; override tercatat di audit |
| K-004 | Renderer Markdown aman (GFM, Mermaid, callout, sanitasi), tautan pintar `[[asset:]] [[ip:]] [[doc:]]`, backlinks | K-002 | Test XSS: `<script>` & `javascript:` dinetralkan |
| K-005 | Versi: daftar, ambil, diff, restore | K-002 | Restore membuat versi baru, riwayat utuh |
| K-006 | Lampiran: upload multipart (allowlist mime, 10 MB, sha256, path acak), unduh dengan `Content-Disposition` aman | K-002 | File `.exe`/mime palsu ditolak; path traversal diuji |
| K-007 | Pencarian: FTS + trigram, endpoint `/documents?q=` dan `/search` gabungan (aset, IP, dokumen, istilah) | K-002 | Pencarian "10.0.0.5" & "nginx 502" menemukan dokumen terkait |
| K-008 | Siklus review (4.1): endpoint `reviewed`, job harian → alert `doc_review`, badge STALE | K-002, T-109 | Test dengan jam dimajukan |
| K-009 | UI Docs: pohon space, daftar, detail baca, editor split + preview, panel samping, riwayat & diff, autosave lokal, 3 state | K-004, K-005, T-007 | Buat/edit/pulihkan dokumen dari UI |
| K-010 | Template: pilih saat buat dokumen; tombol "Buat postmortem" dari insiden resolved | K-009, T-209 | Linimasa ter-pre-fill dari `incident_events` |
| K-011 | Rekomendasi runbook kontekstual di detail insiden & alert (4.6) | K-007, T-209 | Urutan prioritas sesuai aturan; STALE ditandai |
| K-012 | Tab "Docs" di halaman aset + kontrol "Tautkan ke aset" | K-009, T-103 | Dokumen tertaut muncul di aset |

### Fase 2–3 (Kamus)
| ID | Task | Depends | Acceptance |
|---|---|---|---|
| K-020 | Migrasi `glossary_terms` + index; CRUD + validasi (term unik case-insensitive, `see_also` valid), ETag di list | T-008 | Test duplikat `vlan` vs `VLAN` ditolak |
| K-021 | Import/ekspor CSV & JSON dengan dry-run | K-020 | Baris invalid dilaporkan per-baris |
| K-022 | `pnpm seed:glossary` memuat `glossary.id.json` (≥ 120 istilah sesuai bagian 7), idempoten, resolve `see_also` | K-020 | Menjalankan 2× tidak menggandakan; tidak ada `see_also` yatim |
| K-023 | UI Glossary: indeks A–Z, pencarian instan, filter kategori, kartu istilah, form tambah/ubah dengan pratinjau tooltip | K-020, T-007 | 3 state; navigasi dari tooltip ke kartu |
| K-024 | Tooltip otomatis di renderer (4.5): kemunculan pertama, lewati code/heading/link, aturan kapitalisasi singkatan, toggle preferensi user, cache ETag | K-004, K-020 | Unit test aturan (mis. `IP` di dalam `` `ip route` `` tidak ditandai) |
| K-025 | Integrasi `Ctrl+K`: istilah tampil dengan definisi singkat; hitung "dipakai di N dokumen" | K-007, K-020 | Hasil muncul <200 ms pada seed |

### Fase 4
| ID | Task | Depends | Acceptance |
|---|---|---|---|
| K-030 | Ekspor dokumen (.md, PDF) & ekspor space (ZIP + lampiran) | K-009 | ZIP terbuka & struktur folder benar |
| K-031 | Favorit & "Baru dilihat/diubah" di halaman Overview | K-009 | |
| K-032 | Laporan "Kesehatan Dokumentasi": % dokumen STALE, aset tanpa runbook, insiden berulang tanpa postmortem → ditambahkan ke laporan eksekutif T-401 | K-008, T-401 | Angka sesuai data seed |
| K-033 | Playwright e2e: buat runbook dari template → tautkan aset → muncul sebagai saran di insiden; hover istilah menampilkan tooltip | K-011, K-024 | CI hijau |

---

## 9. Pengujian Khusus Modul

- **Keamanan:** XSS via Markdown, `javascript:` URL, SVG upload (ditolak), path traversal lampiran, secret scanner tidak membocorkan nilai, viewer tidak bisa PATCH/POST (authz test per endpoint).
- **Integritas:** versi immutable (UPDATE/DELETE pada `document_versions` ditolak di level aplikasi dan idealnya trigger DB).
- **Konkurensi:** dua editor menyimpan bersamaan → salah satu mendapat 409.
- **Performa:** 2.000 dokumen & 1.000 istilah: daftar < 300 ms, FTS < 200 ms, render dokumen 50 KB < 100 ms.
- **Aksesibilitas:** tooltip dapat diakses keyboard (fokus + `Esc`), kontras sesuai palet, editor dapat dinavigasi tanpa mouse.

---

## 10. Risiko & Keputusan Manusia

1. **Penulisan konten kamus (≈120 definisi)** dibuat agent; **wajib direview manusia** sebelum rilis karena kesalahan definisi teknis menyesatkan junior.
2. **Mermaid** menambah ukuran bundle (~700 KB): muat lazy hanya saat ada blok Mermaid.
3. **Wiki kolaboratif real-time** (seperti Google Docs) sengaja **di luar scope**; cukup optimistic locking.
4. **Dokumen sangat rahasia** (kredensial, diagram sensitif) lebih baik di password manager; pemindai secret hanya jaring pengaman, bukan jaminan.
5. **Bahasa kamus:** definisi default Indonesia + padanan Inggris. Bila butuh dwibahasa penuh, tambahkan kolom `definition_en` pada iterasi berikutnya.
