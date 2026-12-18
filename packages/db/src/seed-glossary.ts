import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { createDb } from './index.js';
import {
  docSpaces,
  documentCategoryLinks,
  documents,
  documentTemplates,
  documentVersions,
  glossaryTerms,
  runbooks,
} from './schema/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface SeedTerm {
  term: string;
  expansion: string | null;
  definition_id: string;
  term_en: string | null;
  category:
    | 'network'
    | 'security'
    | 'server'
    | 'storage_backup'
    | 'monitoring'
    | 'incident_mgmt'
    | 'database'
    | 'cloud_virtualization'
    | 'general';
  aliases: string[];
  example: string | null;
  see_also: string[];
}

const DEFAULT_SPACES = [
  { name: 'Runbooks', slug: 'runbooks', description: 'Panduan penanganan gangguan dan pemulihan', icon: 'book-open', sortOrder: 1 },
  { name: 'SOP & Kebijakan', slug: 'sop', description: 'Prosedur operasional standar dan kebijakan', icon: 'shield', sortOrder: 2 },
  { name: 'Jaringan & Topologi', slug: 'topology', description: 'Diagram jaringan, VLAN, dan routing', icon: 'network', sortOrder: 3 },
  { name: 'Vendor & Kontak', slug: 'vendor', description: 'Informasi vendor, ISP, dan eskalasi', icon: 'phone', sortOrder: 4 },
  { name: 'Panduan Teknis', slug: 'howto', description: 'Tutorial dan catatan teknis harian', icon: 'wrench', sortOrder: 5 },
  { name: 'Postmortem', slug: 'postmortem', description: 'Evaluasi blameless pasca insiden', icon: 'flame', sortOrder: 6 },
];

const BUILTIN_TEMPLATES: Array<{ name: string; docType: 'runbook' | 'sop' | 'postmortem' | 'topology' | 'howto'; contentMarkdown: string }> = [
  {
    name: 'Template Runbook Standar',
    docType: 'runbook',
    contentMarkdown: `# Judul Runbook

## Gejala
- Jelaskan alert atau gejala yang terlihat.

## Dampak
- Layanan dan pengguna yang terdampak.

## Prasyarat
- Akses SSH / VPN yang dibutuhkan.

## Langkah Diagnosis
1. Cek status layanan dan log.

## Langkah Perbaikan
1. Jalankan perintah pemulihan.

## Verifikasi Pemulihan
- Pastikan \`/readyz\` kembali HTTP 200.

## Rollback
- Langkah mengembalikan kondisi jika perbaikan gagal.

## Eskalasi
- Hubungi petugas on-call atau kontak vendor terkait.
`,
  },
  {
    name: 'Template SOP Operasional',
    docType: 'sop',
    contentMarkdown: `# Judul SOP

## Tujuan
- Tujuan prosedur ini.

## Ruang Lingkup
- Sistem dan tim yang tercakup.

## Peran & Tanggung Jawab
- Operator / Admin.

## Prosedur
1. Langkah pertama.

## Kontrol & Bukti Audit
- Catat hasil eksekusi di Audit Log / tiket.
`,
  },
  {
    name: 'Template Postmortem (Blameless)',
    docType: 'postmortem',
    contentMarkdown: `# Postmortem Insiden

## Ringkasan
- Ringkasan singkat kejadian.

## Linimasa
- **00:00** — Deteksi awal.

## Dampak
- Durasi downtime & layanan terdampak.

## Akar Masalah
- Penyebab mendasar (bukan menyalahkan individu).

## Yang Berjalan Baik
- Hal yang membantu pemulihan cepat.

## Yang Perlu Diperbaiki
- Celah monitoring atau prosedur.

## Action Items
- [ ] Tugas perbaikan (Owner + Tenggat)
`,
  },
  {
    name: 'Template Topologi Jaringan',
    docType: 'topology',
    contentMarkdown: `# Topologi Jaringan

## Ringkasan
- Gambaran umum segmen jaringan.

## Diagram (Mermaid)
\`\`\`mermaid
flowchart LR
  ISP --> Firewall --> CoreSwitch --> Server
\`\`\`

## Tabel VLAN / Subnet
| VLAN | CIDR | Fungsi |
|---|---|---|
| 10 | 10.10.10.0/24 | Produksi |

## Titik Kritis & Kontak ISP
- Catat nomor sirkuit dan kontak NOC ISP.
`,
  },
  {
    name: 'Template Onboarding Server Baru',
    docType: 'howto',
    contentMarkdown: `# Onboarding Server Baru

## Checklist
- [ ] Daftarkan aset di ITAM (\`[[asset:hostname]]\`)
- [ ] Alokasikan IP di IPAM (\`[[ip:10.10.10.x]]\`)
- [ ] Pasang monitor HTTP/Ping/SSL
- [ ] Konfigurasikan backup job & verifikasi
- [ ] Pasang agent metrik & token API
- [ ] Daftarkan aturan firewall
`,
  },
];

export async function seedKnowledgeAndGlossary(databaseUrl: string) {
  const { db, pool } = createDb(databaseUrl);
  try {
    // 1. Seed spaces
    for (const s of DEFAULT_SPACES) {
      await db.insert(docSpaces).values(s).onConflictDoNothing({ target: docSpaces.slug });
    }

    // 2. Seed builtin templates
    for (const t of BUILTIN_TEMPLATES) {
      await db
        .insert(documentTemplates)
        .values({ ...t, isBuiltin: true })
        .onConflictDoNothing({ target: documentTemplates.name });
    }

    // 3. Migrate legacy runbooks -> documents (idempotent by space+slug)
    const [rbSpace] = await db.select().from(docSpaces).where(eq(docSpaces.slug, 'runbooks')).limit(1);
    if (rbSpace) {
      const legacyRunbooks = await db.select().from(runbooks);
      for (const rb of legacyRunbooks) {
        if (rb.deletedAt) continue;
        const slug = `rb-${rb.id.slice(0, 8)}`;
        const [inserted] = await db
          .insert(documents)
          .values({
            spaceId: rbSpace.id,
            title: rb.title,
            slug,
            docType: 'runbook',
            status: 'published',
            contentMarkdown: rb.contentMarkdown,
            ownerUserId: rb.updatedBy,
            reviewIntervalDays: 90,
            lastReviewedAt: rb.updatedAt,
            nextReviewAt: new Date(rb.updatedAt.getTime() + 90 * 86_400_000),
            currentVersion: 1,
          })
          .onConflictDoNothing()
          .returning();

        if (inserted) {
          await db
            .insert(documentVersions)
            .values({
              documentId: inserted.id,
              version: 1,
              title: inserted.title,
              contentMarkdown: inserted.contentMarkdown,
              editedBy: rb.updatedBy,
              changeNote: 'Migrasi dari tabel runbooks',
            })
            .onConflictDoNothing();
          await db
            .insert(documentCategoryLinks)
            .values({ documentId: inserted.id, category: rb.category })
            .onConflictDoNothing();
        }
      }
    }

    // 4. Seed glossary terms (two-pass for see_also UUID resolution)
    const seedPath = path.resolve(__dirname, '../seed/glossary.id.json');
    const raw = await fs.readFile(seedPath, 'utf8');
    const terms = JSON.parse(raw) as SeedTerm[];

    const termIdByName = new Map<string, string>();
    for (const item of terms) {
      const [row] = await db
        .insert(glossaryTerms)
        .values({
          term: item.term,
          expansion: item.expansion,
          definitionId: item.definition_id,
          termEn: item.term_en,
          category: item.category,
          aliases: item.aliases,
          example: item.example,
          seeAlso: [],
          autoLink: true,
        })
        .onConflictDoUpdate({
          target: glossaryTerms.term,
          set: {
            expansion: item.expansion,
            definitionId: item.definition_id,
            termEn: item.term_en,
            category: item.category,
            aliases: item.aliases,
            example: item.example,
            updatedAt: new Date(),
          },
        })
        .returning({ id: glossaryTerms.id, term: glossaryTerms.term });
      if (row) {
        termIdByName.set(row.term.toLowerCase(), row.id);
      }
    }

    for (const item of terms) {
      const id = termIdByName.get(item.term.toLowerCase());
      if (!id || !item.see_also?.length) continue;
      const seeIds = item.see_also
        .map((ref) => termIdByName.get(ref.toLowerCase()))
        .filter((v): v is string => Boolean(v));
      if (seeIds.length > 0) {
        await db.update(glossaryTerms).set({ seeAlso: seeIds }).where(eq(glossaryTerms.id, id));
      }
    }

    console.log(`Seeded ${DEFAULT_SPACES.length} spaces, ${BUILTIN_TEMPLATES.length} templates, and ${terms.length} glossary terms.`);
  } finally {
    await pool.end();
  }
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url.endsWith(path.basename(process.argv[1]).replace(/\\/g, '/'));
if (isMain) {
  const dbUrl =
    process.env.DATABASE_URL ?? 'postgresql://infraops:infraops@localhost:5433/infraops';
  await seedKnowledgeAndGlossary(dbUrl);
}
