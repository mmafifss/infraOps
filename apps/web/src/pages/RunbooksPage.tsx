import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { BookOpen, PhoneCall, Plus, Search } from 'lucide-react';
import { apiFetch, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { EmptyState, ErrorState, LoadingSkeleton, useToast } from '../components/ui';

interface RunbookRow {
  id: string;
  title: string;
  category: string;
  contentMarkdown: string;
  tags: string[];
  updatedAt: string;
}

interface ContactRow {
  id: string;
  name: string;
  role: string | null;
  vendor: string | null;
  phone: string | null;
  email: string | null;
  escalationLevel: number;
}

export function RunbooksPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const qc = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'operator';

  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<RunbookRow | null>(null);
  const [showEditor, setShowEditor] = useState(false);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('general');
  const [markdown, setMarkdown] = useState('## Gejala\n\n## Langkah Mitigasi\n1. Cek log\n');

  const [contactForm, setContactForm] = useState({
    name: '',
    role: '',
    phone: '',
    email: '',
    escalationLevel: '1',
  });

  const runbooksQuery = useQuery({
    queryKey: ['runbooks', q],
    queryFn: () => {
      const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
      return apiFetch<{ data: RunbookRow[] }>(`/api/v1/runbooks${qs}`);
    },
  });

  const contactsQuery = useQuery({
    queryKey: ['contacts'],
    queryFn: () => apiFetch<{ data: ContactRow[] }>('/api/v1/contacts'),
  });

  const createRunbookMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/runbooks', {
        method: 'POST',
        body: JSON.stringify({ title, category, contentMarkdown: markdown }),
      }),
    onSuccess: () => {
      pushToast('Runbook disimpan', 'success');
      setShowEditor(false);
      setTitle('');
      qc.invalidateQueries({ queryKey: ['runbooks'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal menyimpan runbook', 'error');
    },
  });

  const createContactMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/contacts', {
        method: 'POST',
        body: JSON.stringify({
          name: contactForm.name,
          role: contactForm.role || null,
          phone: contactForm.phone || null,
          email: contactForm.email || null,
          escalationLevel: Number(contactForm.escalationLevel) || 1,
        }),
      }),
    onSuccess: () => {
      pushToast('Kontak eskalasi ditambahkan', 'success');
      setContactForm({ name: '', role: '', phone: '', email: '', escalationLevel: '1' });
      qc.invalidateQueries({ queryKey: ['contacts'] });
    },
  });

  const handleSaveRunbook = (e: FormEvent) => {
    e.preventDefault();
    createRunbookMutation.mutate();
  };

  const handleAddContact = (e: FormEvent) => {
    e.preventDefault();
    createContactMutation.mutate();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Runbook & Kontak Eskalasi</h1>
          <p className="text-xs text-slate-400">
            Dokumentasi SOP penanganan insiden dengan full-text search dan daftar eskalasi.
          </p>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={() => setShowEditor((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
          >
            <Plus className="h-3.5 w-3.5" /> Runbook Baru
          </button>
        )}
      </div>

      {showEditor && canEdit && (
        <form
          onSubmit={handleSaveRunbook}
          className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3 text-xs"
        >
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <input
              required
              placeholder="Judul Runbook *"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="sm:col-span-2 rounded-lg border border-slate-800 bg-slate-950 px-3 py-2"
            />
            <input
              required
              placeholder="Kategori (network/db/backup)"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <textarea
              rows={8}
              value={markdown}
              onChange={(e) => setMarkdown(e.target.value)}
              className="w-full rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-xs"
            />
            <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 prose prose-invert prose-xs max-w-none overflow-y-auto max-h-52">
              <Markdown remarkPlugins={[remarkGfm]}>{markdown}</Markdown>
            </div>
          </div>
          <button
            type="submit"
            className="rounded-lg bg-sky-600 px-4 py-1.5 font-medium text-white hover:bg-sky-500"
          >
            Simpan Runbook
          </button>
        </form>
      )}

      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Cari isi runbook (full-text search)..."
          className="w-full rounded-lg border border-slate-800 bg-slate-900 py-2 pl-9 pr-3 text-xs"
        />
      </div>

      {runbooksQuery.isLoading ? (
        <LoadingSkeleton rows={4} />
      ) : runbooksQuery.isError ? (
        <ErrorState onRetry={() => runbooksQuery.refetch()} />
      ) : (runbooksQuery.data?.data ?? []).length === 0 ? (
        <EmptyState title="Belum ada runbook" description="Buat runbook SOP pertama Anda." />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="space-y-2">
            {(runbooksQuery.data?.data ?? []).map((rb) => (
              <button
                key={rb.id}
                type="button"
                onClick={() => setSelected(rb)}
                className={`w-full rounded-xl border p-3 text-left text-xs transition-colors ${
                  selected?.id === rb.id
                    ? 'border-sky-500/50 bg-sky-950/20'
                    : 'border-slate-800 bg-slate-900/60 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center gap-2 font-semibold text-slate-100">
                  <BookOpen className="h-3.5 w-3.5 text-sky-400" />
                  <span>{rb.title}</span>
                </div>
                <div className="mt-1 text-[11px] text-slate-400">Kategori: {rb.category}</div>
              </button>
            ))}
          </div>
          <div className="lg:col-span-2 rounded-xl border border-slate-800 bg-slate-900/60 p-5">
            {selected ? (
              <div className="prose prose-invert prose-sm max-w-none">
                <h2>{selected.title}</h2>
                <Markdown remarkPlugins={[remarkGfm]}>{selected.contentMarkdown}</Markdown>
              </div>
            ) : (
              <p className="text-xs text-slate-400">Pilih runbook untuk melihat isinya.</p>
            )}
          </div>
        </div>
      )}

      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <PhoneCall className="h-4 w-4 text-sky-400" />
          <span>Kontak Eskalasi & Vendor</span>
        </div>
        {canEdit && (
          <form onSubmit={handleAddContact} className="grid grid-cols-1 gap-2 sm:grid-cols-5 text-xs">
            <input
              required
              placeholder="Nama *"
              value={contactForm.name}
              onChange={(e) => setContactForm({ ...contactForm, name: e.target.value })}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
            />
            <input
              placeholder="Peran / Vendor"
              value={contactForm.role}
              onChange={(e) => setContactForm({ ...contactForm, role: e.target.value })}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
            />
            <input
              placeholder="Telepon / WA"
              value={contactForm.phone}
              onChange={(e) => setContactForm({ ...contactForm, phone: e.target.value })}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono"
            />
            <input
              type="email"
              placeholder="Email"
              value={contactForm.email}
              onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono"
            />
            <button
              type="submit"
              className="rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
            >
              Tambah Kontak
            </button>
          </form>
        )}
        <div className="divide-y divide-slate-800 rounded-lg border border-slate-800 text-xs">
          {(contactsQuery.data?.data ?? []).map((c) => (
            <div key={c.id} className="flex flex-wrap items-center justify-between px-4 py-2.5">
              <div>
                <span className="font-medium text-slate-100">{c.name}</span>
                {c.role && <span className="ml-2 text-slate-400">({c.role})</span>}
              </div>
              <div className="font-mono text-slate-300">
                L{c.escalationLevel} • {c.phone ?? '—'} • {c.email ?? '—'}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
