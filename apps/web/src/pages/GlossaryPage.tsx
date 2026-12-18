import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookMarked, Download, Plus, Search } from 'lucide-react';
import { apiFetch, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { LoadingSkeleton, Modal, StatusBadge, useToast } from '../components/ui';

interface GlossaryRow {
  id: string;
  term: string;
  expansion: string | null;
  definitionId: string;
  termEn: string | null;
  category: string;
  aliases: string[];
  example: string | null;
}

const CATEGORIES = [
  '',
  'network',
  'security',
  'server',
  'storage_backup',
  'monitoring',
  'incident_mgmt',
  'database',
  'cloud_virtualization',
  'general',
];

const LETTERS = ['', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')];

export function GlossaryPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const qc = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'operator';

  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [letter, setLetter] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({
    term: '',
    expansion: '',
    definitionId: '',
    category: 'network',
    example: '',
  });

  const query = useQuery({
    queryKey: ['glossary', q, category, letter],
    queryFn: () => {
      const p = new URLSearchParams();
      if (q.trim()) p.set('q', q.trim());
      if (category) p.set('category', category);
      if (letter) p.set('letter', letter);
      return apiFetch<{ data: GlossaryRow[] }>(`/api/v1/glossary?${p.toString()}`);
    },
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/glossary', {
        method: 'POST',
        body: JSON.stringify({
          term: form.term,
          expansion: form.expansion || null,
          definitionId: form.definitionId,
          category: form.category,
          example: form.example || null,
        }),
      }),
    onSuccess: () => {
      pushToast('Istilah ditambahkan ke kamus', 'success');
      setForm({ term: '', expansion: '', definitionId: '', category: 'network', example: '' });
      setShowCreate(false);
      qc.invalidateQueries({ queryKey: ['glossary'] });
    },
    onError: (err) => pushToast(err instanceof ApiRequestError ? err.message : 'Gagal menambah istilah', 'error'),
  });

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    createMutation.mutate();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold flex items-center gap-2">
            <BookMarked className="h-5 w-5 text-sky-400" />
            <span>Kamus Teknis Infrastruktur</span>
          </h1>
          <p className="text-xs text-slate-400">
            Referensi istilah jaringan, keamanan, server, backup, dan manajemen insiden ({query.data?.data.length ?? 0} istilah).
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <a
            href="/api/v1/glossary/export?format=csv"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" /> CSV
          </a>
          {canEdit && (
            <button
              type="button"
              onClick={() => setShowCreate((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
            >
              <Plus className="h-3.5 w-3.5" /> Tambah Istilah
            </button>
          )}
        </div>
      </div>

      <Modal
        open={showCreate && canEdit}
        onClose={() => setShowCreate(false)}
        title="Tambah Istilah Kamus"
        subtitle="Istilah yang ditambahkan otomatis tersedia sebagai tooltip di dokumen."
      >
        <form onSubmit={handleCreate} className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">Istilah *</label>
              <input
                required
                placeholder="mis: BGP"
                value={form.term}
                onChange={(e) => setForm({ ...form, term: e.target.value })}
                className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Kategori</label>
              <select
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
              >
                {CATEGORIES.filter(Boolean).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Kepanjangan (opsional)</label>
            <input
              placeholder="Border Gateway Protocol"
              value={form.expansion}
              onChange={(e) => setForm({ ...form, expansion: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Definisi Bahasa Indonesia *</label>
            <textarea
              required
              rows={3}
              placeholder="Jelaskan secara ringkas dan jelas..."
              value={form.definitionId}
              onChange={(e) => setForm({ ...form, definitionId: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Contoh Penerapan (opsional)</label>
            <input
              placeholder="Peering BGP dual-ISP untuk redundansi."
              value={form.example}
              onChange={(e) => setForm({ ...form, example: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            />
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
              className="rounded-lg bg-sky-600 px-4 py-2 font-medium text-white hover:bg-sky-500"
            >
              Simpan Istilah
            </button>
          </div>
        </form>
      </Modal>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-3 top-2 h-3.5 w-3.5 text-slate-400" />
          <input
            placeholder="Cari istilah atau definisi..."
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="w-full rounded-lg border border-slate-800 bg-slate-950 pl-8 pr-3 py-1.5"
          />
        </div>
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
        >
          <option value="">Semua Kategori</option>
          {CATEGORIES.filter(Boolean).map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap gap-1 text-[11px] font-mono">
        {LETTERS.map((l) => (
          <button
            key={l || 'ALL'}
            type="button"
            onClick={() => setLetter(l)}
            className={`rounded px-2 py-0.5 ${letter === l ? 'bg-sky-600 text-white' : 'bg-slate-900 text-slate-400 hover:bg-slate-800'}`}
          >
            {l || 'Semua'}
          </button>
        ))}
      </div>

      {query.isLoading ? (
        <LoadingSkeleton rows={6} />
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3 text-xs">
          {(query.data?.data ?? []).map((t) => (
            <div key={t.id} className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="font-mono text-sm font-bold text-sky-300">{t.term}</span>
                  {t.expansion && <p className="text-[11px] text-slate-400">{t.expansion}</p>}
                </div>
                <StatusBadge status="info" label={t.category} />
              </div>
              <p className="text-slate-200 leading-relaxed">{t.definitionId}</p>
              {t.example && (
                <p className="rounded bg-slate-950/70 px-2.5 py-1.5 font-mono text-[11px] text-slate-400">
                  Contoh: {t.example}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
