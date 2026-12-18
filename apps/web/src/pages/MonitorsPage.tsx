import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Plus } from 'lucide-react';
import { apiFetch, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { DataTable, Modal, SlideOver, StatusBadge, useToast } from '../components/ui';

interface MonitorRow {
  id: string;
  name: string;
  type: 'http' | 'ping' | 'tcp' | 'ssl';
  target: string;
  port: number | null;
  intervalSeconds: number;
  failureThreshold: number;
  currentState: string;
  consecutiveFailures: number;
  sslExpiryDate: string | null;
}

interface MonitorDetail extends MonitorRow {
  uptime30dPct: number | null;
  recentChecks: Array<{
    id: string;
    status: string;
    latencyMs: number;
    statusCode: number | null;
    error: string | null;
    checkedAt: string;
  }>;
}

function LatencySparkline({ checks }: { checks: Array<{ latencyMs: number; status: string }> }) {
  if (checks.length === 0) {
    return <p className="text-xs text-slate-400">Belum ada data latency.</p>;
  }
  const ordered = [...checks].reverse();
  const max = Math.max(10, ...ordered.map((c) => c.latencyMs));
  const w = 420;
  const h = 80;
  const points = ordered
    .map((c, idx) => {
      const x = ordered.length === 1 ? w / 2 : (idx / (ordered.length - 1)) * w;
      const y = h - (c.latencyMs / max) * (h - 10) - 5;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
      <div className="mb-1 flex justify-between text-[11px] text-slate-400">
        <span>Grafik Latency ({ordered.length} check terakhir)</span>
        <span className="font-mono">Max: {max} ms</span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className="h-20 w-full">
        <polyline fill="none" stroke="#38bdf8" strokeWidth="2" points={points} />
      </svg>
    </div>
  );
}

export function MonitorsPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const qc = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'operator';

  const [showCreate, setShowCreate] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: '',
    type: 'http' as 'http' | 'ping' | 'tcp' | 'ssl',
    target: '',
    port: '',
    intervalSeconds: '60',
    failureThreshold: '3',
  });

  const monitorsQuery = useQuery({
    queryKey: ['monitors'],
    queryFn: () => apiFetch<{ data: MonitorRow[] }>('/api/v1/monitors?page_size=100'),
  });

  const detailQuery = useQuery({
    queryKey: ['monitors', selectedId],
    queryFn: () => apiFetch<{ data: MonitorDetail }>(`/api/v1/monitors/${selectedId}`),
    enabled: selectedId !== null,
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/monitors', {
        method: 'POST',
        body: JSON.stringify({
          name: form.name,
          type: form.type,
          target: form.target,
          port: form.port ? Number(form.port) : null,
          intervalSeconds: Number(form.intervalSeconds) || 60,
          failureThreshold: Number(form.failureThreshold) || 3,
        }),
      }),
    onSuccess: () => {
      pushToast('Monitor berhasil dibuat', 'success');
      setShowCreate(false);
      setForm({
        name: '',
        type: 'http',
        target: '',
        port: '',
        intervalSeconds: '60',
        failureThreshold: '3',
      });
      qc.invalidateQueries({ queryKey: ['monitors'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal membuat monitor', 'error');
    },
  });

  const deleteMonitorMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/monitors/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      pushToast('Monitor dihapus', 'info');
      setSelectedId(null);
      qc.invalidateQueries({ queryKey: ['monitors'] });
    },
  });

  const columns: ColumnDef<MonitorRow, unknown>[] = [
    {
      accessorKey: 'name',
      header: 'Nama Monitor',
      cell: ({ row }) => <span className="font-medium text-slate-100">{row.original.name}</span>,
    },
    {
      accessorKey: 'type',
      header: 'Tipe',
      cell: ({ row }) => <span className="font-mono uppercase">{row.original.type}</span>,
    },
    {
      accessorKey: 'target',
      header: 'Target',
      cell: ({ row }) => (
        <span className="font-mono text-sky-300">
          {row.original.target}
          {row.original.port ? `:${row.original.port}` : ''}
        </span>
      ),
    },
    {
      accessorKey: 'currentState',
      header: 'Status',
      cell: ({ row }) => <StatusBadge status={row.original.currentState} />,
    },
    {
      accessorKey: 'intervalSeconds',
      header: 'Interval',
      cell: ({ row }) => <span className="font-mono">{row.original.intervalSeconds}s</span>,
    },
  ];

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    createMutation.mutate();
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold">Monitoring</h1>
          <p className="text-xs text-slate-400">
            Probe HTTP, TCP, ICMP Ping, dan SSL dengan threshold anti-flapping.
          </p>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
          >
            <Plus className="h-3.5 w-3.5" /> Tambah Monitor
          </button>
        )}
      </div>

      <Modal
        open={showCreate && canEdit}
        onClose={() => setShowCreate(false)}
        title="Tambah Monitor Baru"
        subtitle="Konfigurasikan probe HTTP(S), TCP, ICMP Ping, atau SSL."
      >
        <form onSubmit={handleCreate} className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
          <div className="sm:col-span-2">
            <label className="block text-slate-400 mb-1">Nama Monitor *</label>
            <input
              required
              placeholder="API Gateway Prod"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Tipe Probe</label>
            <select
              value={form.type}
              onChange={(e) =>
                setForm({ ...form, type: e.target.value as 'http' | 'ping' | 'tcp' | 'ssl' })
              }
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            >
              <option value="http">HTTP(S)</option>
              <option value="tcp">TCP</option>
              <option value="ping">ICMP Ping</option>
              <option value="ssl">SSL Cert</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Interval (detik)</label>
            <input
              type="number"
              min={30}
              value={form.intervalSeconds}
              onChange={(e) => setForm({ ...form, intervalSeconds: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Target (URL / Host / IP) *</label>
            <input
              required
              placeholder="https://example.com/healthz"
              value={form.target}
              onChange={(e) => setForm({ ...form, target: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Port (opsional)</label>
            <input
              type="number"
              placeholder="443"
              value={form.port}
              onChange={(e) => setForm({ ...form, port: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 font-mono"
            />
          </div>
          <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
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
              Simpan Monitor
            </button>
          </div>
        </form>
      </Modal>

      <DataTable
        data={monitorsQuery.data?.data ?? []}
        columns={columns}
        isLoading={monitorsQuery.isLoading}
        error={monitorsQuery.isError ? 'Gagal memuat daftar monitor' : null}
        onRetry={() => monitorsQuery.refetch()}
        searchPlaceholder="Cari monitor atau target..."
        emptyTitle="Belum ada monitor"
        emptyDescription="Tambahkan monitor HTTP, TCP, Ping, atau SSL untuk mulai memantau."
        onRowClick={(row) => setSelectedId(row.id)}
      />

      <SlideOver
        open={selectedId !== null}
        onClose={() => setSelectedId(null)}
        title={detailQuery.data?.data.name ?? 'Detail Monitor'}
        subtitle={detailQuery.data?.data.target}
      >
        {detailQuery.data && (
          <div className="space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <StatusBadge status={detailQuery.data.data.currentState} />
              <div className="flex items-center gap-3">
                <span className="font-mono text-slate-300">
                  Uptime 30d:{' '}
                  {detailQuery.data.data.uptime30dPct !== null
                    ? `${detailQuery.data.data.uptime30dPct}%`
                    : '—'}
                </span>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => deleteMonitorMutation.mutate(detailQuery.data.data.id)}
                    className="rounded border border-rose-500/40 px-2 py-0.5 text-[11px] text-rose-300 hover:bg-rose-500/20"
                  >
                    Hapus
                  </button>
                )}
              </div>
            </div>

            <LatencySparkline checks={detailQuery.data.data.recentChecks} />

            <div className="space-y-2">
              <h3 className="font-semibold text-slate-300">Riwayat Check Terbaru</h3>
              <div className="divide-y divide-slate-800 rounded-lg border border-slate-800">
                {detailQuery.data.data.recentChecks.length === 0 ? (
                  <p className="p-3 text-slate-400">Belum ada hasil check.</p>
                ) : (
                  detailQuery.data.data.recentChecks.slice(0, 15).map((c) => (
                    <div key={c.id} className="flex items-center justify-between px-3 py-2">
                      <div className="flex items-center gap-2">
                        <StatusBadge status={c.status} />
                        <span className="font-mono text-slate-300">{c.latencyMs} ms</span>
                        {c.statusCode && (
                          <span className="font-mono text-slate-400">HTTP {c.statusCode}</span>
                        )}
                      </div>
                      <span className="text-[11px] text-slate-400 font-mono">
                        {new Date(c.checkedAt).toLocaleString('id-ID')}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </SlideOver>
    </div>
  );
}
