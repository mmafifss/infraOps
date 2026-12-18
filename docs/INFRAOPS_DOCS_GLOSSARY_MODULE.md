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


J. FASE 5 — Advanced Ops & Portfolio Differentiators

> **Prasyarat:** Gate Fase 3 lulus (Fase 4 boleh paralel, tapi T-406 dan T-410 sebaiknya selesai sebelum T-5xx terakhir).
> Semua task Fase 5 tunduk pada Konvensi (C), Definition of Done, dan Locked Decisions (B1). Fitur **sengaja tidak dikerjakan**: password vault, ticketing penuh ala Jira/ServiceNow, chatbot AI di atas log (lihat `docs/BACKLOG.md`).
> **Urutan rekomendasi:** 5A → 5B → 5C → 5D → 5E → 5F. Tiap sub-fase bisa dirilis sendiri. Jika waktu terbatas, kerjakan minimal **5A, 5B, 5F**.

### J1. Skema Tambahan (migrasi baru, jangan ubah tabel lama kecuali disebut)

**5A — Capacity & Lifecycle**
- `capacity_forecasts`: id, asset_id, metric enum(`disk`,`ram`,`cpu`), mount (nullable), slope_per_day, r_squared, projected_full_at (nullable), computed_at — unique(asset_id, metric, mount)
- `eol_products`: id, slug (mis. `ubuntu`), name, synced_at
- `eol_cycles`: id, product_id, cycle (mis. `22.04`), release_date, eol_date (nullable), lts bool, latest_version
- `assets` tambah kolom: `os_product_slug` (nullable), `os_cycle` (nullable) — diisi manual atau parsing dari field `os`
- `lifecycle_findings`: id, asset_id, kind enum(`os_eol`,`os_eol_soon`,`warranty_expired`), eol_date, state enum(`open`,`accepted_risk`,`resolved`), accepted_by, accepted_reason, detected_at

**5B — Change Management & Postmortem**
- `changes`: id, number (`CHG-0007`), title, description, asset_id (nullable), service_id (nullable), type enum(`standard`,`normal`,`emergency`), risk enum(`low`,`medium`,`high`), planned_start, planned_end, actual_start, actual_end, rollback_plan, status enum(`draft`,`approved`,`in_progress`,`completed`,`failed`,`rolled_back`,`cancelled`), requested_by, approved_by, outcome_notes
- `change_assets`: change_id, asset_id (many-to-many)
- `postmortems`: id, incident_id (unique), summary, impact, timeline_md, root_cause, what_went_well, what_went_wrong, lessons, status enum(`draft`,`published`), published_at, author_id
- `action_items`: id, postmortem_id (nullable), incident_id (nullable), title, owner_id, due_date, priority enum(`low`,`medium`,`high`), status enum(`open`,`in_progress`,`done`,`wont_do`), done_at

**5C — Service Catalog & Dependency Map**
- `services`: id, name, description, tier enum(`tier0`,`tier1`,`tier2`,`tier3`), owner_user_id, status_page_visible bool, current_state enum(`operational`,`degraded`,`outage`,`unknown`)
- `service_components`: id, service_id, asset_id (nullable), monitor_id (nullable), subnet_id (nullable), role (mis. `database`, `web`), criticality enum(`hard`,`soft`) — `hard` = service mati jika komponen mati
- `service_dependencies`: service_id, depends_on_service_id (cegah siklus di aplikasi)

**5D — Operasi Tim (On-call & Status Page)**
- `oncall_schedules`: id, name, timezone, rotation_type enum(`daily`,`weekly`), handoff_time, is_active
- `oncall_participants`: id, schedule_id, user_id, position
- `oncall_overrides`: id, schedule_id, user_id, starts_at, ends_at, reason
- `escalation_policies`: id, name, is_default
- `escalation_steps`: id, policy_id, step_order, delay_minutes, target_type enum(`schedule`,`user`,`channel`), target_id
- `alerts` tambah kolom: `escalation_policy_id` (nullable), `escalation_step` int default 0, `next_escalation_at` (nullable)
- `status_updates`: id, incident_id (nullable), service_id (nullable), kind enum(`investigating`,`identified`,`monitoring`,`resolved`,`maintenance`), message, published_by, published_at
- `user_notification_prefs`: user_id, telegram_chat_id_enc, phone_enc, email_override

**5E — Network & Discovery**
- `network_devices`: asset_id (pk, FK), vendor enum(`cisco_ios`,`mikrotik`,`juniper`,`linux`,`generic`), ssh_host, ssh_port, credential_enc (bytea), backup_cron, last_backup_at, last_backup_status
- `config_snapshots`: id, asset_id, content (text, dibatasi 2 MB), content_sha256, size_bytes, captured_at, changed_from_previous bool — dedup: simpan baris baru hanya jika hash berubah
- `discovery_scans`: id, subnet_id, scan_type enum(`ping_sweep`,`tcp_top100`), schedule_cron, last_run_at, is_active
- `discovered_hosts`: id, scan_id, subnet_id, ip_address (`inet`), mac (nullable), hostname_rdns, open_ports int[], first_seen_at, last_seen_at, state enum(`new`,`known`,`ignored`,`gone`), matched_asset_id (nullable)

**5F — Integrasi & Infra-as-Code**
- `integrations`: id, type enum(`proxmox`,`vmware`), name, base_url, credential_enc, sync_cron, last_synced_at, last_status, config jsonb
- `integration_sync_log`: id, integration_id, started_at, finished_at, created_count, updated_count, retired_count, error
- `assets` tambah kolom: `external_source` (nullable), `external_id` (nullable) — unique(external_source, external_id)

### J2. Aturan Perilaku Tambahan

**D5-1. Forecast kapasitas (T-501)**
- Job harian 02:00. Untuk tiap `(asset, disk-mount)`: ambil rata-rata harian 14–30 hari terakhir dari `metric_samples`, **regresi linear OLS** (`x`=hari, `y`=persen terpakai). Hitung `slope_per_day`, `r_squared`.
- `projected_full_at = now + (100 − nilai_terakhir) / slope` hanya jika `slope > 0.05 %/hari` dan `r_squared ≥ 0.6` dan data ≥ 7 hari; selain itu `NULL` (jangan memprediksi dari data buruk).
- Alert `capacity_forecast` (severity warn) jika `projected_full_at` < 14 hari, critical jika < 3 hari. Fingerprint per `(asset, mount)`.
- Fungsi regresi taruh di `packages/shared` + unit test dengan data sintetis (naik linier, datar, noise tinggi).

**D5-2. EOL tracking (T-502/T-503)**
- Sumber data: `https://endoflife.date/api/<product>.json` dan `/api/all.json`. **Worker meng-cache ke DB**, sync mingguan; jika sumber gagal, pakai data terakhir (jangan error). Tidak ada panggilan ke endoflife.date dari browser.
- Domain `endoflife.date` wajib ada di daftar egress yang diizinkan (dokumentasikan di `docs/OPERATIONS.md`).
- `lifecycle_findings`: `os_eol` jika `eol_date <= today`; `os_eol_soon` jika ≤ 180 hari. User bisa **accept risk** (wajib alasan; tercatat di audit log).
- Parsing otomatis `assets.os` (mis. "Ubuntu 22.04.4 LTS" → `ubuntu` / `22.04`) dengan pemetaan manual yang bisa diedit; jika gagal parse → tampilkan "perlu dipetakan", jangan menebak.

**D5-3. Cron monitor generik (T-504)**
- Generalisasi `backup_jobs`: tambah tabel `cron_monitors` (id, asset_id nullable, name, schedule_cron, timezone, grace_minutes, max_duration_seconds, token terikat) dan `cron_runs` dengan mesin yang **sama** dengan backup-watch (D4), diekstrak ke modul `schedule-watch` bersama. Endpoint: `POST /api/v1/webhooks/cron` (Bearer token, event `start|finish|fail`, `exit_code`, `output_tail` ≤ 2 KB).
- Backup tetap fitur terpisah (skor, ukuran); jangan memigrasi data lama.
- Sediakan snippet shell: `curl` wrapper `ioh-run -- <command>` yang otomatis kirim start/finish + exit code.

**D5-4. Change management (T-505)**
- Status mengikuti alur: `draft → approved → in_progress → completed | failed | rolled_back`. `emergency` boleh `draft → in_progress` langsung, tapi wajib di-review retroaktif (flag `needs_review`).
- Perubahan `normal/high-risk` butuh approver ≠ requester (enforce di API).
- **Korelasi:** detail insiden menampilkan "Perubahan dalam 24 jam sebelum `started_at` pada aset/service yang sama"; changes ditandai `suspected_cause` jika insiden terjadi saat `actual_start..actual_end + 2 jam`. KPI: % insiden yang berkaitan dengan change (change failure rate = `failed+rolled_back / completed+failed+rolled_back`).
- Bentrok jadwal: peringatkan jika `planned_start..end` bertabrakan dengan maintenance window lain pada aset sama.
- Saat `in_progress`, otomatis buat maintenance window (suppress alert) untuk aset terkait; tutup saat selesai.

**D5-5. Postmortem (T-506)**
- Postmortem bisa dibuat hanya untuk insiden `resolved`. Template blameless: dilarang field "siapa yang salah" (UI memberi hint bahasa blameless). Timeline di-prefill dari `incident_events` + alert + change terkait.
- `action_items` muncul di halaman "My Action Items" dan masuk reminder (H-3 dan jatuh tempo) via alert engine (`source = action_item`). Tambah enum source ini lewat migrasi.
- KPI: % insiden critical/high yang punya postmortem terbit ≤ 7 hari; % action item selesai tepat waktu.

**D5-6. Service catalog & impact analysis (T-507/T-508)**
- Status service dihitung ulang tiap perubahan state komponen: `outage` jika ada komponen `hard` yang `down`; `degraded` jika komponen `soft` down atau komponen `hard` `degraded`; `unknown` jika semua komponen `unknown`; selain itu `operational`. Dependensi antar service **diwariskan**: jika service yang menjadi dependensi `hard`-nya `outage`, service ini minimal `degraded` (propagasi maks 5 level, deteksi siklus saat menyimpan).
- **Impact analysis:** `GET /api/v1/assets/:id/impact` → daftar service terdampak (langsung + transitif) beserta tier. Tampil di alert dan insiden: "Aset ini menopang 3 service (1 tier0)".
- Severity alert boleh dinaikkan otomatis jika aset menopang service `tier0/tier1` (setting, default aktif).
- UI graf: React Flow (pakai `@xyflow/react`), node berwarna sesuai status, layout otomatis (dagre), klik node → drawer detail. Fallback tampilan tabel untuk mobile.

**D5-7. On-call & eskalasi (T-509/T-510)**
- Menentukan "siapa on-call sekarang": `override` aktif menang, selain itu hitung dari rotasi (`rotation_type`, `handoff_time`, timezone). Fungsi murni di `packages/shared` + unit test (pergantian hari/minggu, DST tidak relevan untuk WIB tapi tetap uji timezone lain).
- Eskalasi: saat alert `firing` & belum di-ack, worker mengevaluasi `next_escalation_at`; naik ke step berikutnya (`delay_minutes`), kirim notifikasi ke target step. Ack menghentikan eskalasi. Maks 5 step, semua tercatat di `notification_log` (+ kolom `escalation_step`).
- Notifikasi on-call personal memakai `user_notification_prefs` (Telegram chat id pribadi). Sediakan tombol "Test notifikasi saya".
- Jika tidak ada orang on-call pada suatu waktu → fallback ke channel default + alert `oncall_gap` terhadap admin.

**D5-8. Status page (T-511)**
- Halaman `/status` **tanpa login** (read-only) hanya memuat service dengan `status_page_visible = true`: status saat ini, uptime 90 hari per service (dari rollup), insiden/maintenance aktif & 14 hari terakhir dari `status_updates`.
- **Tidak boleh bocor:** hostname, IP, nama aset, detail error. Hanya nama service + pesan yang dipublikasikan manual. Cache 30 detik, rate-limit per IP, header `noindex` (setting opsional untuk publik).
- Operator menulis `status_updates` dari halaman insiden ("Publikasikan ke status page").

**D5-9. Backup konfigurasi jaringan (T-512/T-513)**
- Eksekusi di `worker` via SSH (library `ssh2`), perintah dari **allowlist per vendor** (mis. `show running-config`, `/export` untuk MikroTik); tidak ada perintah bebas dari user. Kredensial terenkripsi (AES-GCM); host key **wajib diverifikasi** (TOFU: simpan fingerprint pertama, tolak jika berubah + alert).
- Simpan snapshot hanya jika `sha256` berubah. **Normalisasi** sebelum hash: buang baris dinamis (timestamp, `! Last configuration change`, `ntp clock-period`) agar tidak ada diff palsu.
- **Redaksi secret** di tampilan (password hash/community string `****`), mode "tampilkan asli" hanya admin dan tercatat di audit log.
- UI diff side-by-side (library `diff`), timeline snapshot, alert `config_changed` (severity info) saat ada perubahan di luar `change` yang `in_progress` pada aset tsb (indikasi perubahan tak tercatat).
- Retensi snapshot: simpan 100 versi terakhir per perangkat (setting).

**D5-10. Auto-discovery (T-514/T-515)**
- Worker menjalankan `nmap` (`-sn` ping sweep atau top-100 TCP) **hanya** pada subnet yang diizinkan (`discovery_scans`), dengan `spawn` argumen array; batasi subnet maks /22 per scan, jalankan di luar jam sibuk, rate dibatasi (`--max-rate`). Container worker butuh `cap_add: [NET_RAW, NET_ADMIN]` bila perlu ARP; dokumentasikan.
- Output `-oX` diparse. Cocokkan ke `ip_addresses`; host aktif tanpa catatan → `state=new` + alert info "host tak terdaftar". Aksi di UI: **Daftarkan sebagai aset** (pre-fill IP, hostname rDNS, port), **Abaikan**, atau **Tandai known**. Host tidak terlihat 3 scan berturut-turut → `gone`; jika `ip_addresses.status=used` tapi `gone` → temuan "IP terpakai tapi tidak merespons".
- **Legal/etis:** README memperingatkan hanya scan jaringan milik sendiri. Default nonaktif sampai admin menyalakan.

**D5-11. Integrasi Proxmox/VMware (T-516/T-517)**
- Adapter berantarmuka `IntegrationAdapter { listVMs(): ExternalVM[] }`; implementasi `ProxmoxAdapter` (API token, `GET /api2/json/cluster/resources?type=vm`) dahulu; VMware (vCenter REST) menyusul. Verifikasi TLS aktif (opsi `ca_cert`/fingerprint untuk self-signed, **bukan** "skip verify").
- Sync: upsert berdasar `(external_source, external_id)`; VM yang hilang dari sumber → status `retired` setelah 2 sync (bukan hapus). Field milik manusia (owner, lokasi, notes) **tidak ditimpa**. Log hasil ke `integration_sync_log`.
- Token API integrasi hanya butuh hak **read-only**; dokumentasikan cara membuat role minimal di Proxmox.

**D5-12. Prometheus `/metrics` (T-518)**
- Endpoint `GET /metrics` (format text exposition) dilindungi Bearer token scope `metrics` (atau allowlist IP). Ekspos: `ioh_monitor_up{monitor,asset}`, `ioh_monitor_latency_ms`, `ioh_ssl_days_remaining`, `ioh_alerts_firing{severity}`, `ioh_backup_health_score{job}`, `ioh_backup_last_success_timestamp`, `ioh_incident_open_total`, `ioh_capacity_days_to_full{asset,mount}`, `ioh_service_status{service}`, plus metrik internal worker (`ioh_worker_jobs_total`, `ioh_worker_last_heartbeat_timestamp`). Cardinality dibatasi (label hanya id/nama stabil).
- Sertakan `deploy/monitoring/` berisi `prometheus.yml` + `grafana-dashboard.json` (provisioned) + compose profile opsional `--profile observability`.

**D5-13. IaC & CI/CD (T-519–T-521)**
- GitHub Actions: `ci.yml` (typecheck, lint, test dengan service Postgres, build image), `release.yml` (tag `v*` → build & push image ke GHCR, Trivy scan), `deploy.yml` (manual `workflow_dispatch` → jalankan Ansible).
- Ansible role: `docker`, `infraops` (template compose + `.env` dari Ansible Vault, pull image, `docker compose up -d`, health check `/readyz`, rollback ke tag sebelumnya jika gagal), `caddy`, `node_exporter` opsional. Inventory contoh + `ansible-lint` hijau.
- Terraform (opsional tapi disarankan): provider Proxmox → provisioning VM Ubuntu (cloud-init). Hasil `terraform output` → inventory Ansible. Jika tidak punya Proxmox, sediakan alternatif Vagrant/multipass di `docs/`.
- **Seluruh langkah harus teruji di home lab asli**; bukti (screenshot/log) disimpan di `docs/evidence/` untuk portofolio.

---

### J3. Task Fase 5

#### 5A — Capacity & Lifecycle
| ID | Task | Depends | Acceptance |
|---|---|---|---|
| T-501 | Migrasi `capacity_forecasts` + job regresi OLS (D5-1) + alert `capacity_forecast` + fungsi di `packages/shared` | T-201 | Unit test: naik linier → tanggal benar ±1 hari; datar/noisy → `NULL` |
| T-502 | Migrasi EOL + sync `endoflife.date` ke cache DB (mingguan, tahan gagal) + pemetaan `assets.os` → product/cycle | T-101 | Test dengan fixture JSON; sumber gagal tidak mematahkan app |
| T-503 | `lifecycle_findings` + alert + UI tab "Lifecycle" (EOL, garansi) + accept-risk dengan alasan | T-502, T-109 | Test: EOL terdeteksi, accept-risk tercatat audit |
| T-504 | UI Capacity: grafik tren + garis proyeksi + daftar "penuh dalam N hari"; widget di Overview | T-501, T-203 | Proyeksi tampil di grafik; 3 state UI |

#### 5B — Cron Generik, Change & Postmortem
| ID | Task | Depends | Acceptance |
|---|---|---|---|
| T-505 | Ekstrak modul `schedule-watch` dari backup-watch + `cron_monitors/cron_runs` + `POST /webhooks/cron` + snippet `ioh-run` | T-205 | Test regresi backup tetap hijau; cron missed memicu alert |
| T-506 | UI Cron Monitors (daftar, riwayat run, snippet copy-paste) | T-505 | Snippet teruji di container |
| T-507 | Migrasi `changes`, `change_assets` + CRUD + alur status + aturan approver (D5-4) + auto maintenance window | T-208, T-109 | Test: requester tak bisa approve sendiri; window dibuat/ditutup |
| T-508 | Korelasi change↔insiden (24 jam sebelumnya, `suspected_cause`) + deteksi bentrok jadwal + KPI change failure rate | T-507, T-211 | Test dengan data seed |
| T-509 | UI Changes (kalender + daftar, detail, form approval) | T-507 | 3 state UI; tampil di tab aset |
| T-510 | Migrasi `postmortems`, `action_items` + template blameless + prefill timeline (D5-5) | T-209, T-508 | Test: hanya insiden resolved yang bisa dibuat postmortem |
| T-511 | UI Postmortem editor + "My Action Items" + reminder via alert engine + KPI postmortem/action item | T-510 | Reminder H-3 & jatuh tempo terkirim (test fake timers) |

#### 5C — Service Catalog & Dependency Map
| ID | Task | Depends | Acceptance |
|---|---|---|---|
| T-512 | Migrasi `services`, `service_components`, `service_dependencies` + CRUD + deteksi siklus | T-101 | Test: siklus ditolak |
| T-513 | Kalkulator status service + propagasi dependensi (D5-6) sebagai fungsi murni di `packages/shared` | T-512, T-108 | Tabel kasus unit test (hard/soft, 5 level, siklus) |
| T-514 | Endpoint impact analysis + tampil di alert/insiden + auto-naik severity untuk tier0/tier1 | T-513, T-209 | Test: aset → service terdampak transitif benar |
| T-515 | UI Service Catalog + graf dependensi `@xyflow/react` (warna status, klik → drawer) + fallback tabel mobile | T-513, T-007 | Graf render 50 node tanpa lag; mobile aman |

#### 5D — On-call, Eskalasi & Status Page
| ID | Task | Depends | Acceptance |
|---|---|---|---|
| T-516 | Migrasi on-call + fungsi `whoIsOnCall(schedule, at)` + override | T-109 | Unit test rotasi harian/mingguan/override/timezone |
| T-517 | Migrasi eskalasi + engine eskalasi di worker + `user_notification_prefs` + test notifikasi personal | T-516, T-110 | Test: tak di-ack → naik step sesuai delay; ack menghentikan |
| T-518 | UI On-call (jadwal kalender, override, "siapa jaga sekarang" di topbar) + UI Escalation Policy | T-516 | 3 state UI; `oncall_gap` terdeteksi |
| T-519 | Status page publik `/status` + `status_updates` + tombol "Publikasikan" di insiden (D5-8) | T-515, T-209 | Test keamanan: respons tidak memuat hostname/IP; rate-limit aktif |

#### 5E — Network Config Backup & Discovery
| ID | Task | Depends | Acceptance |
|---|---|---|---|
| T-520 | Migrasi `network_devices`, `config_snapshots` + CRUD kredensial terenkripsi + TOFU host key | T-101 | Secret tak pernah di respons; host key berubah → ditolak + alert |
| T-521 | Worker SSH collector allowlist per vendor (cisco_ios, mikrotik, linux) + normalisasi + dedup hash | T-520 | Test dengan server SSH dummy (container `linuxserver/openssh-server`) |
| T-522 | UI Config: timeline snapshot, diff side-by-side, redaksi secret, alert `config_changed` tanpa change aktif | T-521, T-507 | Diff benar; redaksi teruji unit test |
| T-523 | Migrasi discovery + worker nmap (ping sweep/top100) + parser `-oX` + batas subnet (D5-10) | T-102 | Test dengan sampel XML; subnet > /22 ditolak |
| T-524 | Rekonsiliasi host ↔ IPAM + state machine (`new/known/ignored/gone`) + alert host tak terdaftar | T-523, T-109 | Test: host baru, host hilang 3 scan |
| T-525 | UI Discovery (daftar host baru, aksi Daftarkan/Abaikan, temuan "IP terpakai tak merespons") | T-524 | Daftarkan → aset + IP terbuat |

#### 5F — Integrasi, Observability & IaC
| ID | Task | Depends | Acceptance |
|---|---|---|---|
| T-526 | Framework integrasi (`IntegrationAdapter`, tabel, sync log, scheduler) + `ProxmoxAdapter` + upsert aman (tak timpa field manusia) | T-101 | Test dengan mock API; VM hilang → `retired` setelah 2 sync |
| T-527 | `VMwareAdapter` (vCenter REST) — opsional, lewati jika tak ada lab | T-526 | Mock test |
| T-528 | UI Integrations (tambah, test koneksi, jalankan sync, log) | T-526 | Kredensial tak terbaca ulang |
| T-529 | Endpoint `/metrics` Prometheus + token scope `metrics` + metrik internal worker (D5-12) | T-406 | Test format exposition valid (`promtool check metrics` di CI) |
| T-530 | `deploy/monitoring/` Prometheus + Grafana provisioned + compose profile `observability` | T-529 | `docker compose --profile observability up` → dashboard terisi |
| T-531 | GitHub Actions `ci.yml` + `release.yml` (GHCR + Trivy) | T-409 | Pipeline hijau; image ter-publish |
| T-532 | Ansible role `docker/infraops/caddy` + Vault + health-check + rollback + `ansible-lint` | T-531 | Deploy ke VM bersih berhasil end-to-end; rollback teruji |
| T-533 | Terraform Proxmox (cloud-init VM) → output ke inventory Ansible (atau alternatif multipass/Vagrant) | T-532 | `terraform apply` → VM → Ansible deploy → `/readyz` 200 |
| T-534 | `docs/evidence/`: screenshot/log deploy nyata, diagram arsitektur final, `docs/PORTFOLIO.md` (ringkasan, keputusan desain, apa yang dipelajari, demo script 5 menit) | semua | Dokumen lengkap, link ke bukti |

### J4. Gate Fase 5
Skenario demo (harus bisa dijalankan berurutan tanpa edit manual):
1. VM baru dibuat via **Terraform** → di-deploy **Ansible** → muncul otomatis di inventaris lewat sync **Proxmox**.
2. Discovery menemukan host tak terdaftar → didaftarkan sebagai aset.
3. Service "Aplikasi X" didefinisikan dengan komponen DB + web. DB dimatikan → alert naik severity (tier1), **impact analysis** menyebut Aplikasi X, status page berubah `outage`.
4. Alert tak di-ack 10 menit → **eskalasi** ke on-call berikutnya.
5. Insiden dibuat, ada **change** 1 jam sebelumnya yang ditandai `suspected_cause`; insiden resolved → **postmortem** dengan action item.
6. Grafik disk menunjukkan **proyeksi penuh** dalam N hari; temuan **EOL** untuk OS lama tampil.
7. Config switch/router diubah manual di luar change → alert `config_changed` + diff tampil.
8. Grafana menampilkan dashboard dari `/metrics`.

### J5. Perubahan pada Bagian Lain
- **Bagian I (Risiko):** tambahkan butir "Fase 5 membutuhkan home lab (min. 1 hypervisor/Proxmox + 2–3 VM + 1 perangkat jaringan atau emulator seperti GNS3/containerlab) agar bukti nyata bisa diambil."
- **Bagian C (Konvensi):** semua task Fase 5 yang memakai kredensial eksternal (SSH, Proxmox, vCenter) wajib: enkripsi at rest, TLS/host-key verification, akses minimum (read-only), dan tercatat di `audit_log`.
- **Bagian A:** fitur Fase 5 yang dikecualikan (vault password, ticketing penuh, AI chatbot) dicatat di `docs/BACKLOG.md` dengan alasan, agar tidak dikerjakan agent secara tidak sengaja.
- **Total task:** 52 (Fase 0–4) + 34 (Fase 5) = **86 task**.