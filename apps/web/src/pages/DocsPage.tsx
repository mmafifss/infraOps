import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { diffLines } from 'diff';
import {
  BookOpen,
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  FilePlus2,
  History,
  Paperclip,
  Trash2,
} from 'lucide-react';
import { apiFetch, ApiRequestError, getCsrfToken } from '../lib/api';
import { useAuth } from '../lib/auth';
import { LoadingSkeleton, Modal, StatusBadge, useToast } from '../components/ui';

interface SpaceRow {
  id: string;
  name: string;
  slug: string;
  description: string | null;
}

interface DocRow {
  id: string;
  spaceId: string;
  title: string;
  slug: string;
  docType: string;
  status: 'draft' | 'published' | 'archived';
  contentMarkdown: string;
  currentVersion: number;
  nextReviewAt: string | null;
  isStale: boolean;
}

interface DocDetail extends DocRow {
  versions: Array<{ id: string; version: number; title: string; contentMarkdown: string; changeNote: string | null; at: string }>;
  attachments: Array<{ id: string; filename: string; sizeBytes: number }>;
  linkedAssets: Array<{ id: string; hostname: string; status: string }>;
  backlinks: Array<{ id: string; title: string; slug: string }>;
}

interface GlossaryTerm {
  id: string;
  term: string;
  expansion: string | null;
  definitionId: string;
  aliases: string[];
  autoLink: boolean;
}

function applySmartLinksAndGlossary(
  md: string,
  terms: GlossaryTerm[],
  enableGlossary: boolean,
): string {
  // Replace [[asset:x]], [[ip:x]], [[doc:x]], [[term:x]] with readable markdown links/badges
  const out = md
    .replace(/\[\[asset:([^\]]+)\]\]/g, (_m, host) => `[Asset: ${host}](/assets?q=${encodeURIComponent(host)})`)
    .replace(/\[\[ip:([^\]]+)\]\]/g, (_m, ip) => `[IP: ${ip}](/ipam?q=${encodeURIComponent(ip)})`)
    .replace(/\[\[doc:([^\]]+)\]\]/g, (_m, slug) => `[Doc: ${slug}](/docs?slug=${encodeURIComponent(slug)})`)
    .replace(/\[\[term:([^\]]+)\]\]/g, (_m, t) => `**${t}**`);

  if (!enableGlossary || terms.length === 0) return out;

  // Highlight first occurrence of autoLink terms outside code blocks
  const seen = new Set<string>();
  const segments = out.split(/(```[\s\S]*?```|`[^`]+`)/g);
  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg; // skip code blocks / inline code
      let s = seg;
      for (const t of terms) {
        if (!t.autoLink || seen.has(t.id)) continue;
        const isAllCaps = t.term === t.term.toUpperCase() && t.term.length <= 4;
        const escaped = t.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`\\b(${escaped})\\b`, isAllCaps ? '' : 'i');
        if (re.test(s)) {
          seen.add(t.id);
          const tip = `${t.expansion ? `${t.expansion} — ` : ''}${t.definitionId.slice(0, 80)}`.replace(/"/g, "'");
          s = s.replace(re, `[$1](/glossary?q=${encodeURIComponent(t.term)} "${tip}")`);
        }
      }
      return s;
    })
    .join('');
}

export function DocsPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const qc = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'operator';
  const isAdmin = user?.role === 'admin';

  const [spaceFilter, setSpaceFilter] = useState<string>('');
  const [searchQ, setSearchQ] = useState('');
  const [searchParams] = useSearchParams();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<'read' | 'edit' | 'history'>('read');
  const [glossaryTooltips, setGlossaryTooltips] = useState(
    () => localStorage.getItem('infraops_glossary_tooltips') !== 'false',
  );
  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState({
    spaceId: '',
    title: '',
    docType: 'runbook',
    templateId: '',
  });
  const [editDraft, setEditDraft] = useState({
    title: '',
    status: 'published' as 'draft' | 'published' | 'archived',
    contentMarkdown: '',
    changeNote: '',
  });

  const spacesQuery = useQuery({
    queryKey: ['doc-spaces'],
    queryFn: () => apiFetch<{ data: SpaceRow[] }>('/api/v1/doc-spaces'),
  });

  const templatesQuery = useQuery({
    queryKey: ['document-templates'],
    queryFn: () =>
      apiFetch<{ data: Array<{ id: string; name: string; docType: string }> }>('/api/v1/document-templates'),
  });

  const docsQuery = useQuery({
    queryKey: ['documents', spaceFilter, searchQ],
    queryFn: () => {
      const p = new URLSearchParams();
      if (spaceFilter) p.set('space', spaceFilter);
      if (searchQ.trim()) p.set('q', searchQ.trim());
      return apiFetch<{ data: DocRow[] }>(`/api/v1/documents?${p.toString()}`);
    },
  });

  useEffect(() => {
    const slugParam = searchParams.get('slug');
    if (!slugParam || !docsQuery.data?.data) return;
    const match = docsQuery.data.data.find((d) => d.slug === slugParam);
    if (match) setSelectedId(match.id);
  }, [searchParams, docsQuery.data]);

  const glossaryQuery = useQuery({
    queryKey: ['glossary', 'all-for-docs'],
    queryFn: () => apiFetch<{ data: GlossaryTerm[] }>('/api/v1/glossary'),
    staleTime: 5 * 60_000,
  });

  const detailQuery = useQuery({
    queryKey: ['documents', selectedId],
    queryFn: () => apiFetch<{ data: DocDetail }>(`/api/v1/documents/${selectedId}`),
    enabled: selectedId !== null,
  });

  useEffect(() => {
    const d = detailQuery.data?.data;
    if (!d) return;
    setEditDraft({
      title: d.title,
      status: d.status,
      contentMarkdown: d.contentMarkdown,
      changeNote: '',
    });
  }, [detailQuery.data]);

  const createDocMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ data: DocRow }>('/api/v1/documents', {
        method: 'POST',
        body: JSON.stringify({
          spaceId: createForm.spaceId || spacesQuery.data?.data[0]?.id,
          title: createForm.title,
          docType: createForm.docType,
          status: 'published',
          ...(createForm.templateId ? { templateId: createForm.templateId } : {}),
        }),
      }),
    onSuccess: (res) => {
      pushToast('Dokumen dibuat', 'success');
      setShowCreate(false);
      setCreateForm({ spaceId: '', title: '', docType: 'runbook', templateId: '' });
      qc.invalidateQueries({ queryKey: ['documents'] });
      if (res.data?.id) {
        setSelectedId(res.data.id);
        setMode('edit');
      }
    },
    onError: (err) => pushToast(err instanceof ApiRequestError ? err.message : 'Gagal membuat dokumen', 'error'),
  });

  const saveDocMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/v1/documents/${selectedId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expectedVersion: detailQuery.data?.data.currentVersion ?? 1,
          title: editDraft.title,
          status: editDraft.status,
          contentMarkdown: editDraft.contentMarkdown,
          ...(editDraft.changeNote ? { changeNote: editDraft.changeNote } : {}),
        }),
      }),
    onSuccess: () => {
      pushToast('Dokumen disimpan (versi baru dibuat)', 'success');
      setMode('read');
      qc.invalidateQueries({ queryKey: ['documents'] });
    },
    onError: (err) => pushToast(err instanceof ApiRequestError ? err.message : 'Gagal menyimpan dokumen', 'error'),
  });

  const markReviewedMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/documents/${id}/reviewed`, { method: 'POST', body: '{}' }),
    onSuccess: () => {
      pushToast('Dokumen ditandai sudah direview', 'success');
      qc.invalidateQueries({ queryKey: ['documents'] });
    },
  });

  const restoreVerMutation = useMutation({
    mutationFn: (ver: number) =>
      apiFetch(`/api/v1/documents/${selectedId}/restore/${ver}`, { method: 'POST', body: '{}' }),
    onSuccess: () => {
      pushToast('Versi dipulihkan', 'success');
      setMode('read');
      qc.invalidateQueries({ queryKey: ['documents'] });
    },
  });

  const deleteDocMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/documents/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      pushToast('Dokumen dihapus', 'info');
      setSelectedId(null);
      qc.invalidateQueries({ queryKey: ['documents'] });
    },
  });

  const handleUploadAttachment = async (file: File) => {
    if (!selectedId) return;
    const fd = new FormData();
    fd.append('file', file);
    const csrf = getCsrfToken();
    const res = await fetch(`/api/v1/documents/${selectedId}/attachments`, {
      method: 'POST',
      credentials: 'include',
      headers: csrf ? { 'x-csrf-token': csrf } : undefined,
      body: fd,
    });
    if (res.ok) {
      pushToast('Lampiran diunggah', 'success');
      qc.invalidateQueries({ queryKey: ['documents', selectedId] });
    } else {
      pushToast('Gagal mengunggah lampiran', 'error');
    }
  };

  const doc = detailQuery.data?.data;
  const renderedMarkdown = useMemo(() => {
    const src = mode === 'edit' ? editDraft.contentMarkdown : (doc?.contentMarkdown ?? '');
    return applySmartLinksAndGlossary(src, glossaryQuery.data?.data ?? [], glossaryTooltips);
  }, [mode, editDraft.contentMarkdown, doc?.contentMarkdown, glossaryQuery.data, glossaryTooltips]);

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    createDocMutation.mutate();
  };

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-4">
      <aside className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-xs">
        <div className="flex items-center justify-between">
          <h1 className="text-sm font-semibold flex items-center gap-1.5">
            <BookOpen className="h-4 w-4 text-sky-400" /> Knowledge Base
          </h1>
          {canEdit && (
            <button
              type="button"
              onClick={() => setShowCreate((v) => !v)}
              className="rounded bg-sky-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-sky-500"
            >
              + Baru
            </button>
          )}
        </div>

        <input
          placeholder="Cari dokumen..."
          value={searchQ}
          onChange={(e) => setSearchQ(e.target.value)}
          className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
        />

        <div className="space-y-1">
          <button
            type="button"
            onClick={() => setSpaceFilter('')}
            className={`w-full rounded px-2 py-1 text-left ${!spaceFilter ? 'bg-sky-500/15 text-sky-300' : 'text-slate-400 hover:bg-slate-800'}`}
          >
            Semua Space
          </button>
          {(spacesQuery.data?.data ?? []).map((s) => (
            <div key={s.id} className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setSpaceFilter(s.id)}
                className={`flex-1 rounded px-2 py-1 text-left ${spaceFilter === s.id ? 'bg-sky-500/15 text-sky-300' : 'text-slate-400 hover:bg-slate-800'}`}
              >
                {s.name}
              </button>
              <a
                href={`/api/v1/doc-spaces/${s.id}/export`}
                title="Ekspor Space ZIP"
                className="p-1 text-slate-500 hover:text-sky-300"
              >
                <Download className="h-3 w-3" />
              </a>
            </div>
          ))}
        </div>

        <div className="border-t border-slate-800 pt-3 space-y-1 max-h-96 overflow-y-auto">
          {docsQuery.isLoading ? (
            <LoadingSkeleton rows={4} />
          ) : (
            (docsQuery.data?.data ?? []).map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => {
                  setSelectedId(d.id);
                  setMode('read');
                }}
                className={`w-full rounded-lg px-2.5 py-2 text-left transition-colors ${
                  selectedId === d.id
                    ? 'bg-sky-500/15 border border-sky-500/30 text-sky-200'
                    : 'hover:bg-slate-800/60 text-slate-300'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-medium truncate">{d.title}</span>
                  {d.isStale && <StatusBadge status="down" label="STALE" />}
                </div>
                <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                  {d.docType} • v{d.currentVersion}
                </div>
              </button>
            ))
          )}
        </div>
      </aside>

      <section className="lg:col-span-3 space-y-4">
        <Modal
          open={showCreate && canEdit}
          onClose={() => setShowCreate(false)}
          title="Buat Dokumen Baru"
          subtitle="Pilih space, tipe dokumen, dan template bawaan jika diperlukan."
        >
          <form onSubmit={handleCreate} className="space-y-3 text-xs">
            <div>
              <label className="block text-slate-400 mb-1">Judul Dokumen *</label>
              <input
                required
                placeholder="Contoh: Runbook Failover PostgreSQL"
                value={createForm.title}
                onChange={(e) => setCreateForm({ ...createForm, title: e.target.value })}
                className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-400 mb-1">Space</label>
                <select
                  value={createForm.spaceId}
                  onChange={(e) => setCreateForm({ ...createForm, spaceId: e.target.value })}
                  className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
                >
                  <option value="">-- Space Default --</option>
                  {(spacesQuery.data?.data ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Tipe Dokumen</label>
                <select
                  value={createForm.docType}
                  onChange={(e) => setCreateForm({ ...createForm, docType: e.target.value })}
                  className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
                >
                  <option value="runbook">runbook</option>
                  <option value="sop">sop</option>
                  <option value="topology">topology</option>
                  <option value="howto">howto</option>
                  <option value="vendor">vendor</option>
                  <option value="postmortem">postmortem</option>
                  <option value="general">general</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Template (opsional)</label>
              <select
                value={createForm.templateId}
                onChange={(e) => setCreateForm({ ...createForm, templateId: e.target.value })}
                className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
              >
                <option value="">-- Tanpa Template --</option>
                {(templatesQuery.data?.data ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="rounded-lg border border-slate-700 px-4 py-2 text-slate-300 hover:bg-slate-800"
              >
                Batal
              </button>
              <button
                type="submit"
                className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-4 py-2 font-medium text-white hover:bg-sky-500"
              >
                <FilePlus2 className="h-3.5 w-3.5" /> Buat Dokumen
              </button>
            </div>
          </form>
        </Modal>

        {!doc ? (
          <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/30 p-10 text-center space-y-3 text-xs">
            <BookOpen className="h-8 w-8 text-sky-400 mx-auto" />
            <h2 className="text-sm font-semibold">Pilih Dokumen atau Mulai dari Template</h2>
            <p className="text-slate-400">
              Mendukung Markdown GFM, tautan pintar ([[asset:host]], [[ip:x]], [[doc:slug]]), pemindai secret otomatis, dan tooltip kamus teknis.
            </p>
            {canEdit && (
              <button
                type="button"
                onClick={() => setShowCreate(true)}
                className="rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
              >
                Mulai dari Template
              </button>
            )}
          </div>
        ) : (
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <div>
                <h2 className="text-base font-semibold">{doc.title}</h2>
                <div className="flex flex-wrap items-center gap-2 mt-1 text-[11px] font-mono text-slate-400">
                  <StatusBadge status="info" label={doc.docType} />
                  <StatusBadge status={doc.status === 'published' ? 'up' : 'warning'} label={doc.status} />
                  {doc.isStale && <StatusBadge status="down" label="STALE" />}
                  <span>v{doc.currentVersion}</span>
                  {doc.nextReviewAt && <span>Review due: {doc.nextReviewAt.slice(0, 10)}</span>}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <label className="inline-flex items-center gap-1 rounded border border-slate-800 px-2 py-1 text-[11px] text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={glossaryTooltips}
                    onChange={(e) => {
                      setGlossaryTooltips(e.target.checked);
                      localStorage.setItem('infraops_glossary_tooltips', String(e.target.checked));
                    }}
                  />
                  Tooltip Kamus
                </label>
                <button
                  type="button"
                  onClick={() => setMode('read')}
                  className={`inline-flex items-center gap-1 rounded px-2.5 py-1 ${mode === 'read' ? 'bg-sky-600 text-white' : 'border border-slate-700'}`}
                >
                  <Eye className="h-3.5 w-3.5" /> Baca
                </button>
                {canEdit && (
                  <>
                    <button
                      type="button"
                      onClick={() => setMode('edit')}
                      className={`inline-flex items-center gap-1 rounded px-2.5 py-1 ${mode === 'edit' ? 'bg-sky-600 text-white' : 'border border-slate-700'}`}
                    >
                      <Edit3 className="h-3.5 w-3.5" /> Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => markReviewedMutation.mutate(doc.id)}
                      className="inline-flex items-center gap-1 rounded border border-emerald-500/40 px-2.5 py-1 text-emerald-300 hover:bg-emerald-500/20"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" /> Direview
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setMode('history')}
                  className={`inline-flex items-center gap-1 rounded px-2.5 py-1 ${mode === 'history' ? 'bg-sky-600 text-white' : 'border border-slate-700'}`}
                >
                  <History className="h-3.5 w-3.5" /> Versi ({doc.versions.length})
                </button>
                <a
                  href={`/api/v1/documents/${doc.id}/export?format=md`}
                  className="rounded border border-slate-700 px-2 py-1 hover:bg-slate-800"
                >
                  .MD
                </a>
                <a
                  href={`/api/v1/documents/${doc.id}/export?format=pdf`}
                  className="rounded border border-slate-700 px-2 py-1 hover:bg-slate-800"
                >
                  .PDF
                </a>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => deleteDocMutation.mutate(doc.id)}
                    className="rounded border border-rose-500/40 p-1.5 text-rose-300 hover:bg-rose-500/20"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {mode === 'read' && (
              <div className="prose prose-invert prose-sm max-w-none">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{renderedMarkdown}</ReactMarkdown>
              </div>
            )}

            {mode === 'edit' && (
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <input
                    value={editDraft.title}
                    onChange={(e) => setEditDraft({ ...editDraft, title: e.target.value })}
                    className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
                  />
                  <select
                    value={editDraft.status}
                    onChange={(e) =>
                      setEditDraft({ ...editDraft, status: e.target.value as 'draft' | 'published' | 'archived' })
                    }
                    className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
                  >
                    <option value="draft">draft</option>
                    <option value="published">published</option>
                    <option value="archived">archived</option>
                  </select>
                  <input
                    placeholder="Catatan perubahan (opsional)"
                    value={editDraft.changeNote}
                    onChange={(e) => setEditDraft({ ...editDraft, changeNote: e.target.value })}
                    className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
                  />
                </div>
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                  <textarea
                    rows={16}
                    value={editDraft.contentMarkdown}
                    onChange={(e) => setEditDraft({ ...editDraft, contentMarkdown: e.target.value })}
                    className="w-full rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-xs"
                  />
                  <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 prose prose-invert prose-sm max-w-none overflow-y-auto max-h-96">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{renderedMarkdown}</ReactMarkdown>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => saveDocMutation.mutate()}
                  disabled={saveDocMutation.isPending}
                  className="rounded-lg bg-sky-600 px-4 py-1.5 font-medium text-white hover:bg-sky-500"
                >
                  Simpan Perubahan
                </button>
              </div>
            )}

            {mode === 'history' && (
              <div className="space-y-3 text-xs">
                {doc.versions.map((v, idx) => {
                  const prev = doc.versions[idx + 1];
                  const parts = prev ? diffLines(prev.contentMarkdown, v.contentMarkdown) : [];
                  return (
                    <div key={v.id} className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-sky-300">
                          v{v.version} — {v.changeNote ?? 'Pembaruan'} ({new Date(v.at).toLocaleString('id-ID')})
                        </span>
                        {canEdit && v.version !== doc.currentVersion && (
                          <button
                            type="button"
                            onClick={() => restoreVerMutation.mutate(v.version)}
                            className="rounded border border-slate-700 px-2 py-0.5 hover:bg-slate-800"
                          >
                            Pulihkan Versi Ini
                          </button>
                        )}
                      </div>
                      {parts.length > 0 && (
                        <div className="font-mono text-[11px] max-h-40 overflow-y-auto">
                          {parts.map((p, pi) => (
                            <pre
                              key={pi}
                              className={p.added ? 'text-emerald-300' : p.removed ? 'text-rose-300' : 'text-slate-500'}
                            >
                              {p.value}
                            </pre>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 border-t border-slate-800 pt-4 sm:grid-cols-2 text-xs">
              <div>
                <h3 className="font-semibold text-slate-300 mb-1.5 flex items-center gap-1">
                  <Paperclip className="h-3.5 w-3.5" /> Lampiran ({doc.attachments.length})
                </h3>
                {canEdit && (
                  <input
                    type="file"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadAttachment(f);
                    }}
                    className="mb-2 text-[11px] text-slate-400"
                  />
                )}
                {doc.attachments.map((a) => (
                  <div key={a.id} className="font-mono text-slate-400">
                    • {a.filename} ({Math.round(a.sizeBytes / 1024)} KB)
                  </div>
                ))}
              </div>
              <div>
                <h3 className="font-semibold text-slate-300 mb-1.5">
                  Backlinks ({doc.backlinks.length})
                </h3>
                {doc.backlinks.length === 0 ? (
                  <p className="text-slate-500">Belum ada dokumen lain yang menautkan ke sini.</p>
                ) : (
                  doc.backlinks.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setSelectedId(b.id)}
                      className="block text-sky-400 hover:underline"
                    >
                      → {b.title}
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
