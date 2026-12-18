import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, KeyRound, Plus, Printer } from 'lucide-react';
import { apiFetch, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { KpiCard, LoadingSkeleton, StatusBadge, useToast } from '../components/ui';

interface ExecSummary {
  data: {
    uptime30dPct: number;
    mttrSeconds: number;
    resolvedIncidents30d: number;
    backupHealthyPct: number;
    backupJobsTotal: number;
    expiringSsl: Array<{ name: string }>;
    expiringWarranties: Array<{ hostname: string }>;
    expiringLicenses: Array<{ name: string }>;
    fwReview: Array<{ serviceName: string; status: string }>;
  };
}

interface LicenseRow {
  id: string;
  name: string;
  vendor: string | null;
  seats: number;
  expiryDate: string | null;
}

export function ReportsPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const qc = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'operator';

  const [qrCols, setQrCols] = useState('3');
  const [qrRows, setQrRows] = useState('6');
  const [licForm, setLicForm] = useState({
    name: '',
    vendor: '',
    licenseKey: '',
    seats: '1',
    expiryDate: '',
  });

  const execQuery = useQuery({
    queryKey: ['reports', 'executive'],
    queryFn: () => apiFetch<ExecSummary>('/api/v1/reports/executive?format=json'),
  });

  const licQuery = useQuery({
    queryKey: ['licenses'],
    queryFn: () => apiFetch<{ data: LicenseRow[] }>('/api/v1/licenses'),
  });

  const createLicMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/licenses', {
        method: 'POST',
        body: JSON.stringify({
          name: licForm.name,
          vendor: licForm.vendor || null,
          licenseKey: licForm.licenseKey || null,
          seats: Number(licForm.seats) || 1,
          expiryDate: licForm.expiryDate ? new Date(licForm.expiryDate).toISOString() : null,
        }),
      }),
    onSuccess: () => {
      pushToast('Lisensi ditambahkan', 'success');
      setLicForm({ name: '', vendor: '', licenseKey: '', seats: '1', expiryDate: '' });
      qc.invalidateQueries({ queryKey: ['licenses'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal menambah lisensi', 'error');
    },
  });

  const d = execQuery.data?.data;

  const handleAddLic = (e: FormEvent) => {
    e.preventDefault();
    createLicMutation.mutate();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Laporan Eksekutif, Label QR & Lisensi</h1>
          <p className="text-xs text-slate-400">
            Unduh laporan manajemen PDF/CSV, cetak grid label QR A4, dan kelola lisensi software.
          </p>
        </div>
        <div className="flex gap-2 text-xs">
          <a
            href="/api/v1/reports/executive?format=csv"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" /> Eksekutif CSV
          </a>
          <a
            href="/api/v1/reports/executive?format=pdf"
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
          >
            <Download className="h-3.5 w-3.5" /> Eksekutif PDF
          </a>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <KpiCard
          title="Uptime 30 Hari"
          value={d ? `${d.uptime30dPct}%` : '—'}
          loading={execQuery.isLoading}
        />
        <KpiCard
          title="MTTR (30 Hari)"
          value={d ? `${Math.round(d.mttrSeconds / 60)}m` : '—'}
          loading={execQuery.isLoading}
        />
        <KpiCard
          title="Backup Sehat"
          value={d ? `${d.backupHealthyPct}%` : '—'}
          loading={execQuery.isLoading}
        />
        <KpiCard
          title="Perlu Perhatian"
          value={
            d
              ? d.expiringSsl.length +
                d.expiringWarranties.length +
                d.expiringLicenses.length +
                d.fwReview.length
              : '—'
          }
          subtitle="SSL / Garansi / Lisensi / FW"
          loading={execQuery.isLoading}
        />
      </div>

      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-3 text-xs">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Printer className="h-4 w-4 text-sky-400" />
          <span>Cetak Label QR A4 Grid (PDF)</span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5">
            <span>Kolom:</span>
            <input
              type="number"
              min={2}
              max={5}
              value={qrCols}
              onChange={(e) => setQrCols(e.target.value)}
              className="w-16 rounded border border-slate-800 bg-slate-950 px-2 py-1 font-mono"
            />
          </label>
          <label className="flex items-center gap-1.5">
            <span>Baris:</span>
            <input
              type="number"
              min={2}
              max={10}
              value={qrRows}
              onChange={(e) => setQrRows(e.target.value)}
              className="w-16 rounded border border-slate-800 bg-slate-950 px-2 py-1 font-mono"
            />
          </label>
          <a
            href={`/api/v1/assets/qr-labels.pdf?cols=${qrCols}&rows=${qrRows}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
          >
            <Printer className="h-3.5 w-3.5" /> Buka PDF Label QR
          </a>
        </div>
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <KeyRound className="h-4 w-4 text-sky-400" />
          <span>Lisensi Software</span>
        </div>

        {canEdit && (
          <form onSubmit={handleAddLic} className="grid grid-cols-1 gap-2 sm:grid-cols-6 text-xs">
            <input
              required
              placeholder="Nama Lisensi *"
              value={licForm.name}
              onChange={(e) => setLicForm({ ...licForm, name: e.target.value })}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
            />
            <input
              placeholder="Vendor"
              value={licForm.vendor}
              onChange={(e) => setLicForm({ ...licForm, vendor: e.target.value })}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
            />
            <input
              placeholder="License Key (terenkripsi)"
              value={licForm.licenseKey}
              onChange={(e) => setLicForm({ ...licForm, licenseKey: e.target.value })}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono"
            />
            <input
              type="number"
              min={1}
              placeholder="Seats"
              value={licForm.seats}
              onChange={(e) => setLicForm({ ...licForm, seats: e.target.value })}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono"
            />
            <input
              type="date"
              value={licForm.expiryDate}
              onChange={(e) => setLicForm({ ...licForm, expiryDate: e.target.value })}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono"
            />
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
            >
              <Plus className="h-3.5 w-3.5" /> Tambah
            </button>
          </form>
        )}

        {licQuery.isLoading ? (
          <LoadingSkeleton rows={3} />
        ) : (
          <div className="divide-y divide-slate-800 rounded-lg border border-slate-800 text-xs">
            {(licQuery.data?.data ?? []).map((l) => (
              <div key={l.id} className="flex items-center justify-between px-4 py-2.5">
                <div>
                  <span className="font-medium text-slate-100">{l.name}</span>
                  {l.vendor && <span className="ml-2 text-slate-400">({l.vendor})</span>}
                </div>
                <div className="flex items-center gap-2 font-mono">
                  <StatusBadge status="info" label={`${l.seats} seats`} />
                  {l.expiryDate && (
                    <span className="text-slate-400">{l.expiryDate.slice(0, 10)}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
