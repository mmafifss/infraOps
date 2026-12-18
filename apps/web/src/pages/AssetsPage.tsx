import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Download, Plus, QrCode, Upload } from 'lucide-react';
import { apiFetch, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { DataTable, SlideOver, StatusBadge, useToast } from '../components/ui';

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
  const [activeTab, setActiveTab] = useState<'overview' | 'ip' | 'qr'>('overview');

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

      {showImport && canEdit && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-semibold">Import Aset dari CSV</span>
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
            <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-1">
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
      )}

      {showCreate && canEdit && (
        <form
          onSubmit={handleCreate}
          className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 grid grid-cols-1 gap-3 sm:grid-cols-4 text-xs"
        >
          <input
            required
            placeholder="Hostname *"
            value={form.hostname}
            onChange={(e) => setForm({ ...form, hostname: e.target.value })}
            className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2"
          />
          <select
            value={form.type}
            onChange={(e) => setForm({ ...form, type: e.target.value })}
            className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2"
          >
            {['server', 'vm', 'router', 'switch', 'firewall', 'nas', 'workstation', 'printer', 'other'].map(
              (t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ),
            )}
          </select>
          <select
            value={form.status}
            onChange={(e) => setForm({ ...form, status: e.target.value })}
            className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2"
          >
            {['active', 'maintenance', 'spare', 'retired'].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <input
            placeholder="Lokasi (mis: Rack-A1)"
            value={form.location}
            onChange={(e) => setForm({ ...form, location: e.target.value })}
            className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2"
          />
          <input
            placeholder="OS (mis: Ubuntu 24.04)"
            value={form.os}
            onChange={(e) => setForm({ ...form, os: e.target.value })}
            className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2"
          />
          <input
            placeholder="Vendor"
            value={form.vendor}
            onChange={(e) => setForm({ ...form, vendor: e.target.value })}
            className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2"
          />
          <input
            placeholder="Serial Number"
            value={form.serialNumber}
            onChange={(e) => setForm({ ...form, serialNumber: e.target.value })}
            className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2"
          />
          <button
            type="submit"
            disabled={createMutation.isPending}
            className="rounded-lg bg-sky-600 px-3 py-2 font-medium text-white hover:bg-sky-500"
          >
            Simpan Aset
          </button>
        </form>
      )}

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
            <div className="flex gap-2 border-b border-slate-800 pb-2 text-xs">
              {(['overview', 'ip', 'qr'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setActiveTab(tab)}
                  className={`rounded-lg px-3 py-1.5 font-medium ${
                    activeTab === tab
                      ? 'bg-sky-500/15 text-sky-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab === 'overview' ? 'Overview' : tab === 'ip' ? 'IP Address' : 'QR Label'}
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
