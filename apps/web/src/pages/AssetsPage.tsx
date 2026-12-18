import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Download, Plus, QrCode, Upload } from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiFetch, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { DataTable, Modal, SlideOver, StatusBadge, useToast } from '../components/ui';

interface AssetRow {
  id: string;
  hostname: string;
  assetTag: string;
  type: string;
  os: string | null;
  location: string | null;
  vendor: string | null;
  serialNumber: string | null;
  status: string;
  notes: string | null;
  createdAt: string;
}

interface IpRow {
  id: string;
  ipAddress: string;
  status: string;
  subnetName: string;
  subnetCidr: string;
}

export function AssetsPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const qc = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'operator';

  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [selected, setSelected] = useState<AssetRow | null>(null);
  const [activeTab, setActiveTab] = useState<
    'overview' | 'ip' | 'metrics' | 'backups' | 'incidents' | 'runbooks' | 'qr'
  >('overview');
  const [metricRange, setMetricRange] = useState<'24h' | '7d'>('24h');

  const [form, setForm] = useState({
    hostname: '',
    type: 'server',
    status: 'active',
    os: '',
    location: '',
    vendor: '',
    serialNumber: '',
    notes: '',
  });

  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [dryRunResult, setDryRunResult] = useState<{
    valid_count: number;
    invalid_count: number;
    invalid_rows: Array<{ row: number; errors: string[] }>;
  } | null>(null);

  const assetsQuery = useQuery({
    queryKey: ['assets', typeFilter, statusFilter],
    queryFn: () => {
      const params = new URLSearchParams({ page_size: '100' });
      if (typeFilter) params.set('type', typeFilter);
      if (statusFilter) params.set('status', statusFilter);
      return apiFetch<{ data: AssetRow[] }>(`/api/v1/assets?${params.toString()}`);
    },
  });

  const assetIpsQuery = useQuery({
    queryKey: ['ip-addresses', 'by-asset', selected?.id],
    queryFn: () =>
      apiFetch<{ data: IpRow[] }>(`/api/v1/ip-addresses?asset_id=${selected!.id}&page_size=50`),
    enabled: selected !== null && activeTab === 'ip',
  });

  const assetMetricsQuery = useQuery({
    queryKey: ['asset-metrics', selected?.id, metricRange],
    queryFn: () =>
      apiFetch<{
        data: Array<{
          cpuPct: number;
          ramPct: number;
          diskPct: Record<string, number>;
          sampledAt: string;
        }>;
      }>(`/api/v1/assets/${selected!.id}/metrics?range=${metricRange}`),
    enabled: selected !== null && activeTab === 'metrics',
  });

  const assetBackupsQuery = useQuery({
    queryKey: ['asset-backups', selected?.id],
    queryFn: () =>
      apiFetch<{ data: Array<{ id: string; jobName: string; healthScore: number }> }>(
        `/api/v1/backup-jobs?asset_id=${selected!.id}`,
      ),
    enabled: selected !== null && activeTab === 'backups',
  });

  const assetIncidentsQuery = useQuery({
    queryKey: ['asset-incidents', selected?.id],
    queryFn: () =>
      apiFetch<{ data: Array<{ id: string; number: number; title: string; status: string }> }>(
        `/api/v1/incidents?asset_id=${selected!.id}`,
      ),
    enabled: selected !== null && activeTab === 'incidents',
  });

  const assetRunbooksQuery = useQuery({
    queryKey: ['asset-runbooks', selected?.id],
    queryFn: () =>
      apiFetch<{ data: Array<{ id: string; title: string; category: string }> }>(
        `/api/v1/runbooks?asset_id=${selected!.id}`,
      ),
    enabled: selected !== null && activeTab === 'runbooks',
  });

  const deleteAssetMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/assets/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      pushToast('Aset dihapus', 'info');
      setSelected(null);
      qc.invalidateQueries({ queryKey: ['assets'] });
    },
    onError: (err) => pushToast(err instanceof ApiRequestError ? err.message : 'Gagal menghapus aset', 'error'),
  });

  const updateAssetStatusMutation = useMutation({
    mutationFn: (vars: { id: string; status: string }) =>
      apiFetch(`/api/v1/assets/${vars.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: vars.status }),
      }),
    onSuccess: () => {
      pushToast('Status aset diperbarui', 'success');
      qc.invalidateQueries({ queryKey: ['assets'] });
    },
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/assets', {
        method: 'POST',
        body: JSON.stringify({
          hostname: form.hostname,
          type: form.type,
          status: form.status,
          os: form.os || null,
          location: form.location || null,
          vendor: form.vendor || null,
          serialNumber: form.serialNumber || null,
          notes: form.notes || null,
        }),
      }),
    onSuccess: () => {
      pushToast('Aset berhasil ditambahkan', 'success');
      setShowCreate(false);
      setForm({
        hostname: '',
        type: 'server',
        status: 'active',
        os: '',
        location: '',
        vendor: '',
        serialNumber: '',
        notes: '',
      });
      qc.invalidateQueries({ queryKey: ['assets'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal menambah aset', 'error');
    },
  });

  const importMutation = useMutation({
    mutationFn: async (dryRun: boolean) => {
      if (!csvFile) throw new Error('Pilih file CSV terlebih dahulu');
      const fd = new FormData();
      fd.append('file', csvFile);
      return apiFetch<{
        data: {
          valid_count: number;
          invalid_count: number;
          invalid_rows: Array<{ row: number; errors: string[] }>;
          inserted: number;
        };
      }>(`/api/v1/assets/import?dry_run=${dryRun}`, {
        method: 'POST',
        body: fd,
      });
    },
    onSuccess: (res, dryRun) => {
      if (dryRun) {
        setDryRunResult(res.data);
      } else {
        pushToast(`${res.data.inserted} aset berhasil diimport`, 'success');
        setShowImport(false);
        setCsvFile(null);
        setDryRunResult(null);
        qc.invalidateQueries({ queryKey: ['assets'] });
      }
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Import CSV gagal', 'error');
    },
  });

  const columns: ColumnDef<AssetRow, unknown>[] = [
    {
      accessorKey: 'assetTag',
      header: 'Tag',
      cell: ({ row }) => <span className="font-mono text-sky-300">{row.original.assetTag}</span>,
    },
    {
      accessorKey: 'hostname',
      header: 'Hostname',
      cell: ({ row }) => <span className="font-medium text-slate-100">{row.original.hostname}</span>,
    },
    { accessorKey: 'type', header: 'Tipe' },
    {
      accessorKey: 'status',
      header: 'Status',
      cell: ({ row }) => <StatusBadge status={row.original.status} />,
    },
    {
      accessorKey: 'location',
      header: 'Lokasi',
      cell: ({ row }) => row.original.location ?? '—',
    },
    {
      accessorKey: 'os',
      header: 'OS',
      cell: ({ row }) => row.original.os ?? '—',
    },
  ];

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    createMutation.mutate();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Aset & Inventaris</h1>
          <p className="text-xs text-slate-400">Kelola server, VM, perangkat jaringan, dan tag QR.</p>
        </div>
        {canEdit && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowImport((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              <Upload className="h-3.5 w-3.5" /> Import CSV
            </button>
            <button
              type="button"
              onClick={() => setShowCreate((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
            >
              <Plus className="h-3.5 w-3.5" /> Tambah Aset
            </button>
          </div>
        )}
      </div>

      <Modal
        open={showImport && canEdit}
        onClose={() => setShowImport(false)}
        title="Import Aset dari CSV"
        subtitle="Validasi dry-run terlebih dahulu sebelum menyimpan ke database."
      >
        <div className="space-y-4 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-slate-400">Gunakan template resmi agar kolom sesuai.</span>
            <a
              href="/api/v1/assets/import/template"
              className="inline-flex items-center gap-1 text-sky-400 hover:underline"
            >
              <Download className="h-3.5 w-3.5" /> Unduh Template
            </a>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => {
                setCsvFile(e.target.files?.[0] ?? null);
                setDryRunResult(null);
              }}
              className="text-xs text-slate-300"
            />
            <button
              type="button"
              disabled={!csvFile || importMutation.isPending}
              onClick={() => importMutation.mutate(true)}
              className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs hover:bg-slate-700 disabled:opacity-50"
            >
              Validasi (Dry-Run)
            </button>
            {dryRunResult && dryRunResult.invalid_count === 0 && dryRunResult.valid_count > 0 && (
              <button
                type="button"
                disabled={importMutation.isPending}
                onClick={() => importMutation.mutate(false)}
                className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
              >
                Commit {dryRunResult.valid_count} Baris
              </button>
            )}
          </div>
          {dryRunResult && (
            <div className="rounded-lg border border-slate-800 bg-slate-900 p-3 space-y-1">
              <p>
                Valid: <span className="text-emerald-400 font-mono">{dryRunResult.valid_count}</span>{' '}
                • Invalid:{' '}
                <span className="text-rose-400 font-mono">{dryRunResult.invalid_count}</span>
              </p>
              {dryRunResult.invalid_rows.map((r) => (
                <p key={r.row} className="text-rose-300 font-mono">
                  Baris {r.row}: {r.errors.join(', ')}
                </p>
              ))}
            </div>
          )}
        </div>
      </Modal>

      <Modal
        open={showCreate && canEdit}
        onClose={() => setShowCreate(false)}
        title="Tambah Aset Baru"
        subtitle="Isi informasi aset untuk menghasilkan Asset Tag dan QR otomatis."
      >
        <form onSubmit={handleCreate} className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
          <div>
            <label className="block text-slate-400 mb-1">Hostname *</label>
            <input
              required
              placeholder="prod-api-01"
              value={form.hostname}
              onChange={(e) => setForm({ ...form, hostname: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Tipe Aset</label>
            <select
              value={form.type}
              onChange={(e) => setForm({ ...form, type: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            >
              {['server', 'vm', 'router', 'switch', 'firewall', 'nas', 'workstation', 'printer', 'other'].map(
                (t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ),
              )}
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Status</label>
            <select
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            >
              {['active', 'maintenance', 'spare', 'retired'].map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Lokasi</label>
            <input
              placeholder="mis: Rack-A1"
              value={form.location}
              onChange={(e) => setForm({ ...form, location: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Sistem Operasi</label>
            <input
              placeholder="mis: Ubuntu 24.04"
              value={form.os}
              onChange={(e) => setForm({ ...form, os: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Vendor</label>
            <input
              placeholder="mis: Dell / Proxmox"
              value={form.vendor}
              onChange={(e) => setForm({ ...form, vendor: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-slate-400 mb-1">Serial Number</label>
            <input
              placeholder="SN-..."
              value={form.serialNumber}
              onChange={(e) => setForm({ ...form, serialNumber: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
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
              disabled={createMutation.isPending}
              className="rounded-lg bg-sky-600 px-4 py-2 font-medium text-white hover:bg-sky-500"
            >
              Simpan Aset
            </button>
          </div>
        </form>
      </Modal>

      <div className="flex flex-wrap gap-2 text-xs">
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5"
        >
          <option value="">Semua Tipe</option>
          {['server', 'vm', 'router', 'switch', 'firewall', 'nas', 'workstation', 'printer', 'other'].map(
            (t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ),
          )}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5"
        >
          <option value="">Semua Status</option>
          {['active', 'maintenance', 'spare', 'retired'].map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>

      <DataTable
        data={assetsQuery.data?.data ?? []}
        columns={columns}
        isLoading={assetsQuery.isLoading}
        error={assetsQuery.isError ? 'Gagal memuat daftar aset' : null}
        onRetry={() => assetsQuery.refetch()}
        searchPlaceholder="Cari hostname, tag, lokasi..."
        emptyTitle="Belum ada aset terdaftar"
        emptyDescription="Tambahkan aset pertama atau import dari file CSV."
        onRowClick={(row) => {
          setSelected(row);
          setActiveTab('overview');
        }}
      />

      <SlideOver
        open={selected !== null}
        onClose={() => setSelected(null)}
        title={selected?.hostname ?? ''}
        subtitle={selected?.assetTag}
      >
        {selected && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-1.5 border-b border-slate-800 pb-2 text-xs">
              {(
                [
                  ['overview', 'Overview'],
                  ['ip', 'IP'],
                  ['metrics', 'Metrics'],
                  ['backups', 'Backups'],
                  ['incidents', 'Incidents'],
                  ['runbooks', 'Runbooks'],
                  ['qr', 'QR'],
                ] as const
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setActiveTab(tab)}
                  className={`rounded-lg px-2.5 py-1 font-medium ${
                    activeTab === tab
                      ? 'bg-sky-500/15 text-sky-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {activeTab === 'overview' && (
              <dl className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <dt className="text-slate-400">Asset Tag</dt>
                  <dd className="font-mono text-sky-300">{selected.assetTag}</dd>
                </div>
                <div>
                  <dt className="text-slate-400">Status</dt>
                  <dd className="mt-0.5">
                    <StatusBadge status={selected.status} />
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-400">Tipe</dt>
                  <dd>{selected.type}</dd>
                </div>
                <div>
                  <dt className="text-slate-400">Lokasi</dt>
                  <dd>{selected.location ?? '—'}</dd>
                </div>
                <div>
                  <dt className="text-slate-400">OS</dt>
                  <dd>{selected.os ?? '—'}</dd>
                </div>
                <div>
                  <dt className="text-slate-400">Vendor / SN</dt>
                  <dd className="font-mono">
                    {selected.vendor ?? '—'} / {selected.serialNumber ?? '—'}
                  </dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-slate-400">Catatan</dt>
                  <dd className="mt-1 text-slate-300">{selected.notes ?? '—'}</dd>
                </div>
                {canEdit && (
                  <div className="col-span-2 flex flex-wrap items-center gap-2 border-t border-slate-800 pt-3">
                    <select
                      value={selected.status}
                      onChange={(e) => {
                        updateAssetStatusMutation.mutate({ id: selected.id, status: e.target.value });
                        setSelected({ ...selected, status: e.target.value });
                      }}
                      className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs"
                    >
                      <option value="active">active</option>
                      <option value="maintenance">maintenance</option>
                      <option value="spare">spare</option>
                      <option value="retired">retired</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => deleteAssetMutation.mutate(selected.id)}
                      className="rounded border border-rose-500/40 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/20"
                    >
                      Hapus Aset
                    </button>
                  </div>
                )}
              </dl>
            )}

            {activeTab === 'ip' && (
              <div className="space-y-2 text-xs">
                {(assetIpsQuery.data?.data ?? []).length === 0 ? (
                  <p className="text-slate-400">Belum ada IP terkait dengan aset ini.</p>
                ) : (
                  (assetIpsQuery.data?.data ?? []).map((ip) => (
                    <div
                      key={ip.id}
                      className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
                    >
                      <div>
                        <span className="font-mono text-sky-300">{ip.ipAddress}</span>
                        <span className="ml-2 text-slate-400">
                          ({ip.subnetName} • {ip.subnetCidr})
                        </span>
                      </div>
                      <StatusBadge status={ip.status} />
                    </div>
                  ))
                )}
              </div>
            )}

            {activeTab === 'metrics' && (
              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-300">CPU & RAM</span>
                  <div className="flex gap-1">
                    {(['24h', '7d'] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setMetricRange(r)}
                        className={`rounded px-2 py-0.5 font-mono ${
                          metricRange === r ? 'bg-sky-600 text-white' : 'bg-slate-900 text-slate-400'
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>
                {(assetMetricsQuery.data?.data ?? []).length === 0 ? (
                  <p className="text-slate-400">Belum ada data metrik dari agen.</p>
                ) : (
                  <div className="h-56 w-full rounded-lg border border-slate-800 bg-slate-900/50 p-2">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart
                        data={(assetMetricsQuery.data?.data ?? []).map((m) => ({
                          time: new Date(m.sampledAt).toLocaleTimeString('id-ID', {
                            hour: '2-digit',
                            minute: '2-digit',
                          }),
                          cpu: Math.round(m.cpuPct * 10) / 10,
                          ram: Math.round(m.ramPct * 10) / 10,
                        }))}
                      >
                        <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
                        <XAxis dataKey="time" tick={{ fontSize: 10, fill: '#94a3b8' }} />
                        <YAxis domain={[0, 100]} tick={{ fontSize: 10, fill: '#94a3b8' }} width={32} />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: '#020617',
                            borderColor: '#1e293b',
                            fontSize: 11,
                          }}
                        />
                        <Legend wrapperStyle={{ fontSize: 11 }} />
                        <Line type="monotone" dataKey="cpu" name="CPU %" stroke="#38bdf8" dot={false} />
                        <Line type="monotone" dataKey="ram" name="RAM %" stroke="#34d399" dot={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'backups' && (
              <div className="space-y-2 text-xs">
                {(assetBackupsQuery.data?.data ?? []).length === 0 ? (
                  <p className="text-slate-400">Belum ada backup job untuk aset ini.</p>
                ) : (
                  (assetBackupsQuery.data?.data ?? []).map((b) => (
                    <div
                      key={b.id}
                      className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
                    >
                      <span className="font-medium">{b.jobName}</span>
                      <StatusBadge
                        status={b.healthScore >= 80 ? 'up' : 'warning'}
                        label={`Skor ${b.healthScore}`}
                      />
                    </div>
                  ))
                )}
              </div>
            )}

            {activeTab === 'incidents' && (
              <div className="space-y-2 text-xs">
                {(assetIncidentsQuery.data?.data ?? []).length === 0 ? (
                  <p className="text-slate-400">Belum ada insiden tercatat untuk aset ini.</p>
                ) : (
                  (assetIncidentsQuery.data?.data ?? []).map((inc) => (
                    <div
                      key={inc.id}
                      className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
                    >
                      <span>
                        <span className="font-mono text-sky-300 mr-2">
                          INC-{String(inc.number).padStart(4, '0')}
                        </span>
                        {inc.title}
                      </span>
                      <StatusBadge status={inc.status === 'resolved' ? 'resolved' : 'firing'} label={inc.status} />
                    </div>
                  ))
                )}
              </div>
            )}

            {activeTab === 'runbooks' && (
              <div className="space-y-2 text-xs">
                {(assetRunbooksQuery.data?.data ?? []).length === 0 ? (
                  <p className="text-slate-400">Belum ada runbook terkait aset ini.</p>
                ) : (
                  (assetRunbooksQuery.data?.data ?? []).map((rb) => (
                    <div
                      key={rb.id}
                      className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
                    >
                      <span className="font-medium">{rb.title}</span>
                      <span className="text-slate-400">{rb.category}</span>
                    </div>
                  ))
                )}
              </div>
            )}

            {activeTab === 'qr' && (
              <div className="flex flex-col items-start gap-3 text-xs">
                <img
                  src={`/api/v1/assets/${selected.id}/qr?format=svg`}
                  alt={`QR ${selected.assetTag}`}
                  className="h-40 w-40 rounded-lg bg-white p-2"
                />
                <a
                  href={`/api/v1/assets/${selected.id}/qr?format=png`}
                  download={`${selected.assetTag}.png`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 hover:bg-slate-800"
                >
                  <QrCode className="h-3.5 w-3.5" /> Unduh PNG
                </a>
              </div>
            )}
          </div>
        )}
      </SlideOver>
    </div>
  );
}
