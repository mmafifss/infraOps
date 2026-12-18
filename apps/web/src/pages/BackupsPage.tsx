import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Copy, DatabaseBackup, Plus } from 'lucide-react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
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

interface BackupRunRow {
  id: string;
  status: string;
  fileSizeBytes: number | null;
  durationSeconds: number | null;
  errorMessage: string | null;
  reportedAt: string;
}

interface BackupJobRow {
  id: string;
  jobName: string;
  expectedScheduleCron: string;
  timezone: string;
  graceMinutes: number;
  healthScore: number;
  anomalies: string[];
  latestRun: BackupRunRow | null;
  recentRuns: BackupRunRow[];
}

export function BackupsPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const qc = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'operator';

  const [showCreate, setShowCreate] = useState(false);
  const [selected, setSelected] = useState<BackupJobRow | null>(null);
  const [form, setForm] = useState({
    jobName: '',
    expectedScheduleCron: '0 2 * * *',
    timezone: 'Asia/Jakarta',
    graceMinutes: '60',
  });
  const [restoreForm, setRestoreForm] = useState({
    result: 'ok' as 'ok' | 'failed',
    durationSeconds: '',
    notes: '',
  });

  const jobsQuery = useQuery({
    queryKey: ['backup-jobs'],
    queryFn: () =>
      apiFetch<{ data: BackupJobRow[]; meta: { globalScore: number } }>('/api/v1/backup-jobs'),
  });

  const createJobMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/backup-jobs', {
        method: 'POST',
        body: JSON.stringify({
          jobName: form.jobName,
          expectedScheduleCron: form.expectedScheduleCron,
          timezone: form.timezone,
          graceMinutes: Number(form.graceMinutes) || 60,
        }),
      }),
    onSuccess: () => {
      pushToast('Backup job dibuat', 'success');
      setShowCreate(false);
      setForm({
        jobName: '',
        expectedScheduleCron: '0 2 * * *',
        timezone: 'Asia/Jakarta',
        graceMinutes: '60',
      });
      qc.invalidateQueries({ queryKey: ['backup-jobs'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal membuat backup job', 'error');
    },
  });

  const deleteJobMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/backup-jobs/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      pushToast('Backup job dihapus', 'info');
      setSelected(null);
      qc.invalidateQueries({ queryKey: ['backup-jobs'] });
    },
  });

  const restoreMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/v1/backup-jobs/${selected!.id}/restore-tests`, {
        method: 'POST',
        body: JSON.stringify({
          result: restoreForm.result,
          durationSeconds: restoreForm.durationSeconds ? Number(restoreForm.durationSeconds) : null,
          notes: restoreForm.notes || null,
        }),
      }),
    onSuccess: () => {
      pushToast('Hasil uji restore dicatat', 'success');
      setRestoreForm({ result: 'ok', durationSeconds: '', notes: '' });
      qc.invalidateQueries({ queryKey: ['backup-jobs'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal mencatat uji restore', 'error');
    },
  });

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    createJobMutation.mutate();
  };

  const handleRestore = (e: FormEvent) => {
    e.preventDefault();
    restoreMutation.mutate();
  };

  const globalScore = jobsQuery.data?.meta.globalScore ?? 100;
  const cronExample = `curl -fsS -X POST "${window.location.origin}/api/v1/webhooks/backup" -H "Authorization: Bearer <TOKEN_BACKUP>" -H "Content-Type: application/json" -d '{"event":"finish","status":"success","file_size_bytes":104857600}'`;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Backup & Verifikasi Restore</h1>
          <p className="text-xs text-slate-400">
            Pantau jadwal backup, anomali ukuran, missed heartbeat, dan catatan uji restore berkala.
          </p>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
          >
            <Plus className="h-3.5 w-3.5" /> Tambah Backup Job
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <KpiCard
          title="Backup Health Score Global"
          value={`${globalScore} / 100`}
          tone={globalScore >= 80 ? 'success' : globalScore >= 50 ? 'warning' : 'danger'}
          icon={<DatabaseBackup className="h-4 w-4" />}
          loading={jobsQuery.isLoading}
        />
        <KpiCard
          title="Total Job Aktif"
          value={jobsQuery.data?.data.length ?? '—'}
          loading={jobsQuery.isLoading}
        />
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 text-xs flex flex-col justify-between">
          <span className="font-medium text-slate-400">Contoh Webhook Cron</span>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(cronExample);
              pushToast('Skrip webhook disalin ke clipboard', 'info');
            }}
            className="mt-2 inline-flex items-center gap-1.5 self-start rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] text-sky-300 hover:bg-slate-800"
          >
            <Copy className="h-3 w-3" /> Salin Perintah Curl
          </button>
        </div>
      </div>

      <Modal
        open={showCreate && canEdit}
        onClose={() => setShowCreate(false)}
        title="Tambah Backup Job"
        subtitle="Tentukan jadwal cron dan batas grace period sebelum alert backup_missed."
      >
        <form onSubmit={handleCreate} className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
          <div className="sm:col-span-2">
            <label className="block text-slate-400 mb-1">Nama Job *</label>
            <input
              required
              placeholder="pg-prod-nightly"
              value={form.jobName}
              onChange={(e) => setForm({ ...form, jobName: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Jadwal Cron *</label>
            <input
              required
              placeholder="0 2 * * *"
              value={form.expectedScheduleCron}
              onChange={(e) => setForm({ ...form, expectedScheduleCron: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Timezone *</label>
            <input
              required
              value={form.timezone}
              onChange={(e) => setForm({ ...form, timezone: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 font-mono"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-slate-400 mb-1">Grace Period (menit)</label>
            <input
              type="number"
              min={1}
              value={form.graceMinutes}
              onChange={(e) => setForm({ ...form, graceMinutes: e.target.value })}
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
              Simpan Job
            </button>
          </div>
        </form>
      </Modal>

      {jobsQuery.isLoading ? (
        <LoadingSkeleton rows={4} />
      ) : jobsQuery.isError ? (
        <ErrorState onRetry={() => jobsQuery.refetch()} />
      ) : (jobsQuery.data?.data ?? []).length === 0 ? (
        <EmptyState
          title="Belum ada backup job"
          description="Tambahkan jadwal backup untuk mulai memantau status dan skor kesehatannya."
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {(jobsQuery.data?.data ?? []).map((job) => {
            const chartData = [...job.recentRuns]
              .reverse()
              .map((r) => ({
                day: new Date(r.reportedAt).toLocaleDateString('id-ID', {
                  day: '2-digit',
                  month: 'short',
                }),
                mb: Math.round(((r.fileSizeBytes ?? 0) / (1024 * 1024)) * 10) / 10,
              }));

            return (
              <div
                key={job.id}
                onClick={() => setSelected(job)}
                className="cursor-pointer rounded-xl border border-slate-800 bg-slate-900/60 p-4 hover:border-slate-700 transition-colors space-y-3"
              >
                <div className="flex items-start justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100">{job.jobName}</h3>
                    <p className="font-mono text-[11px] text-slate-400">
                      {job.expectedScheduleCron} ({job.timezone}) • grace {job.graceMinutes}m
                    </p>
                  </div>
                  <StatusBadge
                    status={job.healthScore >= 80 ? 'up' : job.healthScore >= 50 ? 'degraded' : 'down'}
                    label={`Skor ${job.healthScore}`}
                  />
                </div>

                {job.anomalies.length > 0 && (
                  <p className="text-[11px] text-amber-300">{job.anomalies.join(' • ')}</p>
                )}

                {chartData.length > 0 && (
                  <div className="h-28 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={chartData}>
                        <XAxis dataKey="day" tick={{ fontSize: 10, fill: '#94a3b8' }} />
                        <YAxis tick={{ fontSize: 10, fill: '#94a3b8' }} width={35} />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: '#020617',
                            borderColor: '#1e293b',
                            fontSize: 11,
                          }}
                        />
                        <Bar dataKey="mb" name="Ukuran (MB)" fill="#38bdf8" radius={[3, 3, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <SlideOver
        open={selected !== null}
        onClose={() => setSelected(null)}
        title={selected?.jobName ?? ''}
        subtitle={selected ? `Skor Kesehatan: ${selected.healthScore}/100` : undefined}
      >
        {selected && (
          <div className="space-y-5 text-xs">
            {user?.role === 'admin' && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => deleteJobMutation.mutate(selected.id)}
                  className="rounded border border-rose-500/40 px-2.5 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20"
                >
                  Hapus Backup Job
                </button>
              </div>
            )}
            {canEdit && (
              <form
                onSubmit={handleRestore}
                className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3"
              >
                <div className="flex items-center gap-2 font-semibold">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  <span>Catat Uji Restore</span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={restoreForm.result}
                    onChange={(e) =>
                      setRestoreForm({ ...restoreForm, result: e.target.value as 'ok' | 'failed' })
                    }
                    className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
                  >
                    <option value="ok">OK (Berhasil)</option>
                    <option value="failed">FAILED (Gagal)</option>
                  </select>
                  <input
                    type="number"
                    placeholder="Durasi (detik)"
                    value={restoreForm.durationSeconds}
                    onChange={(e) =>
                      setRestoreForm({ ...restoreForm, durationSeconds: e.target.value })
                    }
                    className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono"
                  />
                </div>
                <input
                  placeholder="Catatan uji restore (mis: Verified on staging DB)"
                  value={restoreForm.notes}
                  onChange={(e) => setRestoreForm({ ...restoreForm, notes: e.target.value })}
                  className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
                />
                <button
                  type="submit"
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-500"
                >
                  Simpan Uji Restore
                </button>
              </form>
            )}

            <div className="space-y-2">
              <h3 className="font-semibold text-slate-300">Riwayat Run Terbaru</h3>
              <div className="divide-y divide-slate-800 rounded-lg border border-slate-800">
                {selected.recentRuns.length === 0 ? (
                  <p className="p-3 text-slate-400">Belum ada run tercatat.</p>
                ) : (
                  selected.recentRuns.map((r) => (
                    <div key={r.id} className="flex items-center justify-between px-3 py-2">
                      <div className="flex items-center gap-2">
                        <StatusBadge status={r.status} />
                        <span className="font-mono">
                          {r.fileSizeBytes !== null
                            ? `${(r.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB`
                            : '—'}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-slate-400">
                        {new Date(r.reportedAt).toLocaleString('id-ID')}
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
