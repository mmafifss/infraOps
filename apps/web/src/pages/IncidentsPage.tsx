import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Clock, Flame, Plus, Send } from 'lucide-react';
import { apiFetch, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import {
  EmptyState,
  ErrorState,
  KpiCard,
  LoadingSkeleton,
  Modal,
  SlideOver,
  StatusBadge,
  useToast,
} from '../components/ui';

interface IncidentRow {
  id: string;
  number: number;
  title: string;
  severity: string;
  category: string;
  status: 'open' | 'investigating' | 'mitigated' | 'resolved';
  startedAt: string;
  resolvedAt: string | null;
}

interface IncidentDetail extends IncidentRow {
  code: string;
  rootCause: string | null;
  resolutionNotes: string | null;
  events: Array<{ id: string; kind: string; body: string; at: string }>;
  relatedRunbooks: Array<{ id: string; title: string; category: string }>;
  suspectedChanges?: Array<{ id: string; number: number; title: string; status: string; risk: string }>;
}

interface IncidentMetrics {
  data: {
    days: number;
    totalIncidents: number;
    resolvedIncidents: number;
    mttdSeconds: number;
    mttrSeconds: number;
    topCategories: Array<{ category: string; total: number }>;
  };
}

function formatDuration(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.round(sec / 60);
  if (m < 60) return `${m}m`;
  const h = (m / 60).toFixed(1);
  return `${h}h`;
}

export function IncidentsPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const qc = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'operator';

  const [showCreate, setShowCreate] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState({
    title: '',
    severity: 'critical' as 'critical' | 'warning' | 'info',
    category: 'infrastructure',
  });
  const [noteBody, setNoteBody] = useState('');
  const [rootCause, setRootCause] = useState('');
  const [resolutionNotes, setResolutionNotes] = useState('');

  const listQuery = useQuery({
    queryKey: ['incidents'],
    queryFn: () => apiFetch<{ data: IncidentRow[] }>('/api/v1/incidents?page_size=50'),
  });

  const metricsQuery = useQuery({
    queryKey: ['incidents', 'metrics'],
    queryFn: () => apiFetch<IncidentMetrics>('/api/v1/incidents/metrics?days=30'),
  });

  const detailQuery = useQuery({
    queryKey: ['incidents', selectedId],
    queryFn: () => apiFetch<{ data: IncidentDetail }>(`/api/v1/incidents/${selectedId}`),
    enabled: selectedId !== null,
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/incidents', {
        method: 'POST',
        body: JSON.stringify(form),
      }),
    onSuccess: () => {
      pushToast('Insiden dibuat', 'success');
      setShowCreate(false);
      setForm({ title: '', severity: 'critical', category: 'infrastructure' });
      qc.invalidateQueries({ queryKey: ['incidents'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal membuat insiden', 'error');
    },
  });

  const updateStatusMutation = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      apiFetch(`/api/v1/incidents/${selectedId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      pushToast('Insiden diperbarui', 'success');
      qc.invalidateQueries({ queryKey: ['incidents'] });
    },
  });

  const addNoteMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/v1/incidents/${selectedId}/events`, {
        method: 'POST',
        body: JSON.stringify({ body: noteBody }),
      }),
    onSuccess: () => {
      setNoteBody('');
      qc.invalidateQueries({ queryKey: ['incidents', selectedId] });
    },
  });

  const publishStatusMutation = useMutation({
    mutationFn: (inc: IncidentDetail) =>
      apiFetch('/api/v1/status-updates', {
        method: 'POST',
        body: JSON.stringify({
          incidentId: inc.id,
          kind: inc.status === 'resolved' ? 'resolved' : 'investigating',
          message: `[${inc.code}] ${inc.title}`,
        }),
      }),
    onSuccess: () => pushToast('Pembaruan dipublikasikan ke Status Page', 'success'),
  });

  const createPostmortemMutation = useMutation({
    mutationFn: (inc: IncidentDetail) =>
      apiFetch('/api/v1/postmortems', {
        method: 'POST',
        body: JSON.stringify({
          incidentId: inc.id,
          summary: `Postmortem untuk ${inc.code}: ${inc.title}`,
          impact: `Severity ${inc.severity}`,
          rootCause: inc.rootCause ?? 'Sedang diinvestigasi',
          whatWentWell: 'Tim merespons sesuai prosedur',
          whatWentWrong: 'Perlu pencegahan berulang',
          lessons: 'Tambahkan monitoring & alert lebih awal',
        }),
      }),
    onSuccess: () => pushToast('Postmortem draft dibuat', 'success'),
    onError: (err) => pushToast(err instanceof ApiRequestError ? err.message : 'Gagal membuat postmortem', 'error'),
  });

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    createMutation.mutate();
  };

  const m = metricsQuery.data?.data;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Insiden & MTTR/MTTD</h1>
          <p className="text-xs text-slate-400">
            Pelacakan insiden, timeline respons, post-mortem, dan metrik MTTR/MTTD 30 hari.
          </p>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
          >
            <Plus className="h-3.5 w-3.5" /> Buat Insiden
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <KpiCard
          title="MTTR (30 Hari)"
          value={m ? formatDuration(m.mttrSeconds) : '—'}
          subtitle="Mean Time To Resolve"
          icon={<Clock className="h-4 w-4" />}
          loading={metricsQuery.isLoading}
        />
        <KpiCard
          title="MTTD (30 Hari)"
          value={m ? formatDuration(m.mttdSeconds) : '—'}
          subtitle="Mean Time To Detect"
          loading={metricsQuery.isLoading}
        />
        <KpiCard
          title="Total Insiden (30 Hari)"
          value={m?.totalIncidents ?? '—'}
          subtitle={m ? `${m.resolvedIncidents} resolved` : undefined}
          icon={<Flame className="h-4 w-4" />}
          loading={metricsQuery.isLoading}
        />
        <KpiCard
          title="Kategori Terbanyak"
          value={m?.topCategories[0]?.category ?? '—'}
          subtitle={m?.topCategories[0] ? `${m.topCategories[0].total} kejadian` : undefined}
          loading={metricsQuery.isLoading}
        />
      </div>

      <Modal
        open={showCreate && canEdit}
        onClose={() => setShowCreate(false)}
        title="Buat Insiden Baru"
        subtitle="Catat gangguan operasional untuk pelacakan MTTR/MTTD dan postmortem."
      >
        <form onSubmit={handleCreate} className="space-y-3 text-xs">
          <div>
            <label className="block text-slate-400 mb-1">Judul Insiden *</label>
            <input
              required
              placeholder="Contoh: Latensi tinggi pada API Gateway"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">Severity</label>
              <select
                value={form.severity}
                onChange={(e) =>
                  setForm({ ...form, severity: e.target.value as 'critical' | 'warning' | 'info' })
                }
                className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
              >
                <option value="critical">critical</option>
                <option value="warning">warning</option>
                <option value="info">info</option>
              </select>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Kategori *</label>
              <input
                required
                placeholder="network / db / app"
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
              />
            </div>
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
              Simpan Insiden
            </button>
          </div>
        </form>
      </Modal>

      {listQuery.isLoading ? (
        <LoadingSkeleton rows={4} />
      ) : listQuery.isError ? (
        <ErrorState onRetry={() => listQuery.refetch()} />
      ) : (listQuery.data?.data ?? []).length === 0 ? (
        <EmptyState title="Belum ada insiden" description="Semoga tetap aman terkendali." />
      ) : (
        <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/60 text-xs">
          {(listQuery.data?.data ?? []).map((inc) => (
            <button
              key={inc.id}
              type="button"
              onClick={() => setSelectedId(inc.id)}
              className="flex w-full items-center justify-between px-4 py-3 text-left hover:bg-slate-800/40"
            >
              <div className="flex items-center gap-2.5">
                <span className="font-mono text-sky-300">
                  INC-{String(inc.number).padStart(4, '0')}
                </span>
                <StatusBadge status={inc.severity} />
                <span className="font-medium text-slate-100">{inc.title}</span>
                <span className="text-slate-400">[{inc.category}]</span>
              </div>
              <StatusBadge
                status={inc.status === 'resolved' ? 'resolved' : 'firing'}
                label={inc.status.toUpperCase()}
              />
            </button>
          ))}
        </div>
      )}

      <SlideOver
        open={selectedId !== null}
        onClose={() => setSelectedId(null)}
        title={detailQuery.data?.data.title ?? 'Detail Insiden'}
        subtitle={detailQuery.data?.data.code}
      >
        {detailQuery.data && (
          <div className="space-y-5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <StatusBadge status={detailQuery.data.data.severity} />
                <StatusBadge
                  status={detailQuery.data.data.status === 'resolved' ? 'resolved' : 'firing'}
                  label={detailQuery.data.data.status.toUpperCase()}
                />
              </div>
              {canEdit && detailQuery.data.data.status !== 'resolved' && (
                <div className="flex flex-wrap gap-1.5">
                  {(['investigating', 'mitigated', 'resolved'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() =>
                        updateStatusMutation.mutate({
                          status: st,
                          ...(rootCause ? { rootCause } : {}),
                          ...(resolutionNotes ? { resolutionNotes } : {}),
                        })
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 hover:bg-slate-800"
                    >
                      → {st}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => publishStatusMutation.mutate(detailQuery.data.data)}
                    className="rounded border border-sky-500/40 px-2.5 py-1 text-sky-300 hover:bg-sky-500/20"
                  >
                    Publikasikan Status
                  </button>
                </div>
              )}
              {canEdit && detailQuery.data.data.status === 'resolved' && (
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => publishStatusMutation.mutate(detailQuery.data.data)}
                    className="rounded border border-sky-500/40 px-2.5 py-1 text-sky-300 hover:bg-sky-500/20"
                  >
                    Publikasikan Status
                  </button>
                  <button
                    type="button"
                    onClick={() => createPostmortemMutation.mutate(detailQuery.data.data)}
                    className="rounded border border-emerald-500/40 px-2.5 py-1 text-emerald-300 hover:bg-emerald-500/20"
                  >
                    Buat Postmortem
                  </button>
                </div>
              )}
            </div>

            {detailQuery.data.data.relatedRunbooks.length > 0 && (
              <div className="rounded-xl border border-sky-500/30 bg-sky-950/20 p-3 space-y-1.5">
                <div className="flex items-center gap-1.5 font-semibold text-sky-300">
                  <BookOpen className="h-3.5 w-3.5" /> Runbook Terkait
                </div>
                {detailQuery.data.data.relatedRunbooks.map((rb) => (
                  <div key={rb.id} className="text-slate-200">
                    • {rb.title} <span className="text-slate-400">({rb.category})</span>
                  </div>
                ))}
              </div>
            )}

            {(detailQuery.data.data.suspectedChanges ?? []).length > 0 && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-3 space-y-1.5">
                <div className="font-semibold text-amber-300">
                  Perubahan 24 Jam Sebelumnya (Korelasi)
                </div>
                {(detailQuery.data.data.suspectedChanges ?? []).map((ch) => (
                  <div key={ch.id} className="text-slate-200 font-mono">
                    • CHG-{String(ch.number).padStart(4, '0')}: {ch.title} ({ch.status} • {ch.risk})
                  </div>
                ))}
              </div>
            )}

            {canEdit && (
              <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                <input
                  placeholder="Root cause..."
                  value={rootCause}
                  onChange={(e) => setRootCause(e.target.value)}
                  className="w-full rounded border border-slate-800 bg-slate-950 px-2.5 py-1.5"
                />
                <input
                  placeholder="Catatan resolusi..."
                  value={resolutionNotes}
                  onChange={(e) => setResolutionNotes(e.target.value)}
                  className="w-full rounded border border-slate-800 bg-slate-950 px-2.5 py-1.5"
                />
              </div>
            )}

            <div className="space-y-2">
              <h3 className="font-semibold text-slate-300">Timeline</h3>
              {canEdit && (
                <div className="flex gap-2">
                  <input
                    placeholder="Tambah catatan timeline..."
                    value={noteBody}
                    onChange={(e) => setNoteBody(e.target.value)}
                    className="flex-1 rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
                  />
                  <button
                    type="button"
                    disabled={!noteBody.trim()}
                    onClick={() => addNoteMutation.mutate()}
                    className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-white hover:bg-sky-500 disabled:opacity-50"
                  >
                    <Send className="h-3 w-3" /> Kirim
                  </button>
                </div>
              )}
              <div className="divide-y divide-slate-800 rounded-lg border border-slate-800">
                {detailQuery.data.data.events.map((ev) => (
                  <div key={ev.id} className="px-3 py-2">
                    <div className="flex justify-between text-[11px] text-slate-400">
                      <span className="font-mono">{ev.kind}</span>
                      <span>{new Date(ev.at).toLocaleString('id-ID')}</span>
                    </div>
                    <p className="mt-0.5 text-slate-200">{ev.body}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </SlideOver>
    </div>
  );
}
