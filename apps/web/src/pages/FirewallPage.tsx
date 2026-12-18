import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Download, FileSearch, Plus, Shield } from 'lucide-react';
import { apiFetch, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { DataTable, Modal, SlideOver, StatusBadge, useToast } from '../components/ui';

interface FirewallRuleRow {
  id: string;
  assetId: string;
  assetHostname: string;
  portStart: number;
  portEnd: number;
  protocol: string;
  direction: string;
  sourceCidr: string;
  serviceName: string;
  justification: string;
  isTemporary: boolean;
  reviewDueDate: string | null;
  status: string;
}

interface RuleDetail extends FirewallRuleRow {
  history: Array<{ id: string; action: string; note: string | null; at: string }>;
}

export function FirewallPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const qc = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'operator';

  const [showCreate, setShowCreate] = useState(false);
  const [showScan, setShowScan] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [extendDate, setExtendDate] = useState('');
  const [reviewNote, setReviewNote] = useState('');

  const [form, setForm] = useState({
    assetId: '',
    portStart: '443',
    protocol: 'tcp',
    sourceCidr: '10.0.0.0/8',
    serviceName: '',
    justification: '',
    isTemporary: false,
    reviewDueDate: '',
  });

  const [scanForm, setScanForm] = useState({
    assetId: '',
    format: 'ss' as 'ss' | 'nmap_xml',
    content: '',
  });
  const [scanResult, setScanResult] = useState<{
    matchedCount: number;
    unrecordedCount: number;
    unrecorded: Array<{ port: number; protocol: string; service: string; finding: string }>;
  } | null>(null);

  const rulesQuery = useQuery({
    queryKey: ['firewall-rules'],
    queryFn: () => apiFetch<{ data: FirewallRuleRow[] }>('/api/v1/firewall-rules?page_size=100'),
  });

  const assetsQuery = useQuery({
    queryKey: ['assets', 'select'],
    queryFn: () =>
      apiFetch<{ data: Array<{ id: string; hostname: string }> }>('/api/v1/assets?page_size=100'),
  });

  const detailQuery = useQuery({
    queryKey: ['firewall-rules', selectedId],
    queryFn: () => apiFetch<{ data: RuleDetail }>(`/api/v1/firewall-rules/${selectedId}`),
    enabled: selectedId !== null,
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/firewall-rules', {
        method: 'POST',
        body: JSON.stringify({
          assetId: form.assetId,
          portStart: Number(form.portStart),
          protocol: form.protocol,
          sourceCidr: form.sourceCidr,
          serviceName: form.serviceName,
          justification: form.justification,
          isTemporary: form.isTemporary,
          reviewDueDate: form.reviewDueDate ? new Date(form.reviewDueDate).toISOString() : null,
        }),
      }),
    onSuccess: () => {
      pushToast('Firewall rule ditambahkan', 'success');
      setShowCreate(false);
      qc.invalidateQueries({ queryKey: ['firewall-rules'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal menambah rule', 'error');
    },
  });

  const reviewMutation = useMutation({
    mutationFn: (action: 'extend' | 'approve' | 'close') =>
      apiFetch(`/api/v1/firewall-rules/${selectedId}/review`, {
        method: 'POST',
        body: JSON.stringify({
          action,
          ...(action === 'extend' && extendDate
            ? { newReviewDueDate: new Date(extendDate).toISOString() }
            : {}),
          note: reviewNote || undefined,
        }),
      }),
    onSuccess: () => {
      pushToast('Status review rule diperbarui', 'success');
      setReviewNote('');
      qc.invalidateQueries({ queryKey: ['firewall-rules'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal review rule', 'error');
    },
  });

  const scanMutation = useMutation({
    mutationFn: () =>
      apiFetch<{
        data: {
          matchedCount: number;
          unrecordedCount: number;
          unrecorded: Array<{ port: number; protocol: string; service: string; finding: string }>;
        };
      }>('/api/v1/firewall-rules/scan-compare', {
        method: 'POST',
        body: JSON.stringify(scanForm),
      }),
    onSuccess: (res) => setScanResult(res.data),
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal membandingkan port', 'error');
    },
  });

  const columns: ColumnDef<FirewallRuleRow, unknown>[] = [
    {
      accessorKey: 'assetHostname',
      header: 'Aset',
      cell: ({ row }) => <span className="font-medium">{row.original.assetHostname}</span>,
    },
    { accessorKey: 'serviceName', header: 'Layanan' },
    {
      id: 'port',
      header: 'Port',
      cell: ({ row }) => (
        <span className="font-mono text-sky-300">
          {row.original.protocol}/{row.original.portStart}
          {row.original.portEnd !== row.original.portStart ? `-${row.original.portEnd}` : ''}
        </span>
      ),
    },
    {
      accessorKey: 'sourceCidr',
      header: 'Sumber CIDR',
      cell: ({ row }) => <span className="font-mono">{row.original.sourceCidr}</span>,
    },
    {
      accessorKey: 'status',
      header: 'Status',
      cell: ({ row }) => (
        <StatusBadge
          status={
            row.original.status === 'active'
              ? 'active'
              : row.original.status === 'expired'
                ? 'down'
                : row.original.status === 'review_due'
                  ? 'warning'
                  : 'retired'
          }
          label={row.original.status.toUpperCase()}
        />
      ),
    },
  ];

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    createMutation.mutate();
  };

  const handleScan = (e: FormEvent) => {
    e.preventDefault();
    scanMutation.mutate();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Firewall Audit & Port Drift</h1>
          <p className="text-xs text-slate-400">
            Inventaris rule firewall, review rule sementara, export CSV/PDF, dan deteksi port tak tercatat.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <a
            href="/api/v1/firewall-rules/export?format=csv"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" /> CSV
          </a>
          <a
            href="/api/v1/firewall-rules/export?format=pdf"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" /> PDF
          </a>
          {canEdit && (
            <>
              <button
                type="button"
                onClick={() => setShowScan((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 hover:bg-slate-800"
              >
                <FileSearch className="h-3.5 w-3.5" /> Bandingkan ss/nmap
              </button>
              <button
                type="button"
                onClick={() => setShowCreate((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
              >
                <Plus className="h-3.5 w-3.5" /> Tambah Rule
              </button>
            </>
          )}
        </div>
      </div>

      {showScan && canEdit && (
        <form
          onSubmit={handleScan}
          className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3 text-xs"
        >
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <select
              required
              value={scanForm.assetId}
              onChange={(e) => setScanForm({ ...scanForm, assetId: e.target.value })}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2"
            >
              <option value="">Pilih Aset...</option>
              {(assetsQuery.data?.data ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.hostname}
                </option>
              ))}
            </select>
            <select
              value={scanForm.format}
              onChange={(e) =>
                setScanForm({ ...scanForm, format: e.target.value as 'ss' | 'nmap_xml' })
              }
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2"
            >
              <option value="ss">Output ss -tlnp</option>
              <option value="nmap_xml">Output nmap -oX (XML)</option>
            </select>
            <button
              type="submit"
              className="rounded-lg bg-sky-600 px-3 py-2 font-medium text-white hover:bg-sky-500"
            >
              Bandingkan dengan Katalog
            </button>
          </div>
          <textarea
            required
            rows={4}
            placeholder="Tempel hasil ss -tlnp atau nmap -oX di sini..."
            value={scanForm.content}
            onChange={(e) => setScanForm({ ...scanForm, content: e.target.value })}
            className="w-full rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-xs"
          />
          {scanResult && (
            <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-1">
              <p>
                Cocok: <span className="text-emerald-400 font-mono">{scanResult.matchedCount}</span>{' '}
                • Tak Tercatat:{' '}
                <span className="text-rose-400 font-mono">{scanResult.unrecordedCount}</span>
              </p>
              {scanResult.unrecorded.map((u) => (
                <p key={`${u.protocol}-${u.port}`} className="font-mono text-rose-300">
                  {u.protocol}/{u.port} ({u.service}) — {u.finding}
                </p>
              ))}
            </div>
          )}
        </form>
      )}

      <Modal
        open={showCreate && canEdit}
        onClose={() => setShowCreate(false)}
        title="Tambah Rule Firewall"
        subtitle="Catat aturan firewall dan jadwal review untuk rule sementara."
      >
        <form onSubmit={handleCreate} className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
          <div>
            <label className="block text-slate-400 mb-1">Aset *</label>
            <select
              required
              value={form.assetId}
              onChange={(e) => setForm({ ...form, assetId: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            >
              <option value="">Pilih Aset *</option>
              {(assetsQuery.data?.data ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.hostname}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Nama Layanan *</label>
            <input
              required
              placeholder="mis: HTTPS"
              value={form.serviceName}
              onChange={(e) => setForm({ ...form, serviceName: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Port *</label>
            <input
              required
              type="number"
              placeholder="443"
              value={form.portStart}
              onChange={(e) => setForm({ ...form, portStart: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Sumber CIDR *</label>
            <input
              required
              placeholder="10.10.0.0/16"
              value={form.sourceCidr}
              onChange={(e) => setForm({ ...form, sourceCidr: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 font-mono"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-slate-400 mb-1">Justifikasi *</label>
            <input
              required
              placeholder="Alasan pembukaan port"
              value={form.justification}
              onChange={(e) => setForm({ ...form, justification: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            />
          </div>
          <label className="flex items-center gap-2 px-1">
            <input
              type="checkbox"
              checked={form.isTemporary}
              onChange={(e) => setForm({ ...form, isTemporary: e.target.checked })}
            />
            <span>Rule Temporary</span>
          </label>
          <div>
            <input
              type="datetime-local"
              required={form.isTemporary}
              value={form.reviewDueDate}
              onChange={(e) => setForm({ ...form, reviewDueDate: e.target.value })}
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
              Simpan Rule
            </button>
          </div>
        </form>
      </Modal>

      <DataTable
        data={rulesQuery.data?.data ?? []}
        columns={columns}
        isLoading={rulesQuery.isLoading}
        error={rulesQuery.isError ? 'Gagal memuat firewall rules' : null}
        onRetry={() => rulesQuery.refetch()}
        searchPlaceholder="Cari layanan, aset, CIDR..."
        onRowClick={(row) => setSelectedId(row.id)}
      />

      <SlideOver
        open={selectedId !== null}
        onClose={() => setSelectedId(null)}
        title={detailQuery.data?.data.serviceName ?? 'Detail Firewall Rule'}
        subtitle={
          detailQuery.data
            ? `${detailQuery.data.data.protocol}/${detailQuery.data.data.portStart} ← ${detailQuery.data.data.sourceCidr}`
            : undefined
        }
      >
        {detailQuery.data && (
          <div className="space-y-4 text-xs">
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-sky-400" />
              <span>Justifikasi: {detailQuery.data.data.justification}</span>
            </div>

            {canEdit && detailQuery.data.data.status !== 'closed' && (
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 space-y-2">
                <input
                  placeholder="Catatan review..."
                  value={reviewNote}
                  onChange={(e) => setReviewNote(e.target.value)}
                  className="w-full rounded border border-slate-800 bg-slate-950 px-2.5 py-1.5"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="datetime-local"
                    value={extendDate}
                    onChange={(e) => setExtendDate(e.target.value)}
                    className="rounded border border-slate-800 bg-slate-950 px-2 py-1 font-mono"
                  />
                  <button
                    type="button"
                    disabled={!extendDate}
                    onClick={() => reviewMutation.mutate('extend')}
                    className="rounded border border-sky-500/40 px-2.5 py-1 text-sky-200 hover:bg-sky-500/20 disabled:opacity-40"
                  >
                    Extend
                  </button>
                  <button
                    type="button"
                    onClick={() => reviewMutation.mutate('approve')}
                    className="rounded border border-emerald-500/40 px-2.5 py-1 text-emerald-200 hover:bg-emerald-500/20"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => reviewMutation.mutate('close')}
                    className="rounded border border-rose-500/40 px-2.5 py-1 text-rose-200 hover:bg-rose-500/20"
                  >
                    Close
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <h3 className="font-semibold text-slate-300">Riwayat Perubahan</h3>
              <div className="divide-y divide-slate-800 rounded-lg border border-slate-800">
                {detailQuery.data.data.history.map((h) => (
                  <div key={h.id} className="px-3 py-2">
                    <div className="flex justify-between text-[11px] text-slate-400">
                      <span className="font-mono uppercase">{h.action}</span>
                      <span>{new Date(h.at).toLocaleString('id-ID')}</span>
                    </div>
                    {h.note && <p className="mt-0.5 text-slate-200">{h.note}</p>}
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
