import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Calendar, Cpu, GitCommit, ListChecks, Plus } from 'lucide-react';
import { apiFetch, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { StatusBadge, useToast } from '../components/ui';

export function OperationsHubPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const qc = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'operator';

  const [tab, setTab] = useState<'capacity' | 'changes' | 'cron' | 'actions'>('capacity');
  const [chgForm, setChgForm] = useState({
    title: '',
    type: 'normal' as 'standard' | 'normal' | 'emergency',
    risk: 'low' as 'low' | 'medium' | 'high',
    plannedStart: '',
    plannedEnd: '',
    rollbackPlan: '',
  });
  const [cronForm, setCronForm] = useState({ name: '', scheduleCron: '0 * * * *' });

  const capQuery = useQuery({
    queryKey: ['capacity', 'forecasts'],
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          assetHostname: string;
          mount: string;
          slopePerDay: number;
          rSquared: number;
          projectedFullAt: string | null;
        }>;
      }>('/api/v1/capacity/forecasts'),
  });

  const eolQuery = useQuery({
    queryKey: ['lifecycle', 'findings'],
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          assetHostname: string;
          assetOs: string | null;
          kind: string;
          eolDate: string | null;
          state: string;
        }>;
      }>('/api/v1/lifecycle/findings'),
  });

  const changesQuery = useQuery({
    queryKey: ['changes'],
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          number: number;
          title: string;
          type: string;
          risk: string;
          status: string;
        }>;
      }>('/api/v1/changes'),
    enabled: tab === 'changes',
  });

  const cronQuery = useQuery({
    queryKey: ['cron-monitors'],
    queryFn: () =>
      apiFetch<{
        data: Array<{ id: string; name: string; scheduleCron: string; timezone: string }>;
      }>('/api/v1/cron-monitors'),
    enabled: tab === 'cron',
  });

  const actionsQuery = useQuery({
    queryKey: ['action-items'],
    queryFn: () =>
      apiFetch<{
        data: Array<{ id: string; title: string; priority: string; status: string; dueDate: string }>;
      }>('/api/v1/action-items'),
    enabled: tab === 'actions',
  });

  const transitionChangeMutation = useMutation({
    mutationFn: (vars: { id: string; status: string }) =>
      apiFetch(`/api/v1/changes/${vars.id}/transition`, {
        method: 'POST',
        body: JSON.stringify({ status: vars.status }),
      }),
    onSuccess: () => {
      pushToast('Status change diperbarui', 'success');
      qc.invalidateQueries({ queryKey: ['changes'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal mengubah status change', 'error');
    },
  });

  const updateActionMutation = useMutation({
    mutationFn: (vars: { id: string; status: string }) =>
      apiFetch(`/api/v1/action-items/${vars.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: vars.status }),
      }),
    onSuccess: () => {
      pushToast('Status action item diperbarui', 'success');
      qc.invalidateQueries({ queryKey: ['action-items'] });
    },
  });

  const syncEolMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ data?: { synced?: number } }>('/api/v1/lifecycle/sync-eol', {
        method: 'POST',
        body: '{}',
      }),
    onSuccess: (res) => {
      pushToast(`Sinkronisasi EOL selesai (${res?.data?.synced ?? 0} produk)`, 'success');
      qc.invalidateQueries({ queryKey: ['lifecycle', 'findings'] });
    },
  });

  const acceptRiskMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/v1/lifecycle/findings/${id}/accept-risk`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Risiko diterima sementara oleh tim operasi' }),
      }),
    onSuccess: () => {
      pushToast('Risiko EOL ditandai accepted', 'info');
      qc.invalidateQueries({ queryKey: ['lifecycle', 'findings'] });
    },
  });

  const createChangeMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/changes', {
        method: 'POST',
        body: JSON.stringify({
          ...chgForm,
          plannedStart: new Date(chgForm.plannedStart).toISOString(),
          plannedEnd: new Date(chgForm.plannedEnd).toISOString(),
        }),
      }),
    onSuccess: () => {
      pushToast('Change request dibuat', 'success');
      setChgForm({ title: '', type: 'normal', risk: 'low', plannedStart: '', plannedEnd: '', rollbackPlan: '' });
      qc.invalidateQueries({ queryKey: ['changes'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal membuat change', 'error');
    },
  });

  const createCronMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/cron-monitors', {
        method: 'POST',
        body: JSON.stringify(cronForm),
      }),
    onSuccess: () => {
      pushToast('Cron monitor ditambahkan', 'success');
      setCronForm({ name: '', scheduleCron: '0 * * * *' });
      qc.invalidateQueries({ queryKey: ['cron-monitors'] });
    },
  });

  const handleCreateChg = (e: FormEvent) => {
    e.preventDefault();
    createChangeMutation.mutate();
  };

  const handleCreateCron = (e: FormEvent) => {
    e.preventDefault();
    createCronMutation.mutate();
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold">Capacity, Lifecycle, Changes & Cron</h1>
        <p className="text-xs text-slate-400">
          Proyeksi kapasitas OLS, temuan OS EOL, Change Management, Cron Monitors, dan Action Items.
        </p>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-2 text-xs">
        {(
          [
            ['capacity', 'Capacity & EOL', Cpu],
            ['changes', 'Change Management', GitCommit],
            ['cron', 'Cron Monitors', Calendar],
            ['actions', 'Action Items', ListChecks],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium ${
              tab === id ? 'bg-sky-500/15 text-sky-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Icon className="h-3.5 w-3.5" /> {label}
          </button>
        ))}
      </div>

      {tab === 'capacity' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 text-xs">
          <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
            <h2 className="font-semibold text-sm">Proyeksi Kapasitas Disk</h2>
            {(capQuery.data?.data ?? []).length === 0 ? (
              <p className="text-slate-400">Belum ada data proyeksi (butuh minimal 7 hari sampel).</p>
            ) : (
              <div className="divide-y divide-slate-800">
                {capQuery.data!.data.map((c) => (
                  <div key={c.id} className="flex items-center justify-between py-2">
                    <div>
                      <span className="font-medium">{c.assetHostname}</span>
                      <span className="ml-2 font-mono text-slate-400">{c.mount}</span>
                    </div>
                    <span className="font-mono text-sky-300">
                      {c.projectedFullAt
                        ? `Penuh ${c.projectedFullAt.slice(0, 10)}`
                        : `+${c.slopePerDay}%/hr (R²=${c.rSquared})`}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-sm">Temuan OS EOL & Lifecycle</h2>
              {canEdit && (
                <button
                  type="button"
                  onClick={() => syncEolMutation.mutate()}
                  disabled={syncEolMutation.isPending}
                  className="rounded border border-slate-700 px-2.5 py-1 text-[11px] text-sky-300 hover:bg-slate-800"
                >
                  {syncEolMutation.isPending ? 'Syncing...' : 'Sync EOL'}
                </button>
              )}
            </div>
            {(eolQuery.data?.data ?? []).length === 0 ? (
              <p className="text-slate-400">Tidak ada temuan OS EOL.</p>
            ) : (
              <div className="divide-y divide-slate-800">
                {eolQuery.data!.data.map((f) => (
                  <div key={f.id} className="flex items-center justify-between py-2">
                    <div>
                      <p className="font-medium">
                        {f.assetHostname} ({f.assetOs ?? '—'})
                      </p>
                      <p className="font-mono text-[11px] text-slate-400">
                        {f.kind} • EOL: {f.eolDate?.slice(0, 10) ?? '—'}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge status={f.state === 'open' ? 'down' : 'info'} label={f.state} />
                      {canEdit && f.state === 'open' && (
                        <button
                          type="button"
                          onClick={() => acceptRiskMutation.mutate(f.id)}
                          className="rounded border border-slate-700 px-2 py-0.5 hover:bg-slate-800"
                        >
                          Accept Risk
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {tab === 'changes' && (
        <div className="space-y-4 text-xs">
          {canEdit && (
            <form
              onSubmit={handleCreateChg}
              className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 grid grid-cols-1 gap-2 sm:grid-cols-6"
            >
              <input
                required
                placeholder="Judul Change *"
                value={chgForm.title}
                onChange={(e) => setChgForm({ ...chgForm, title: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              />
              <select
                value={chgForm.type}
                onChange={(e) =>
                  setChgForm({ ...chgForm, type: e.target.value as 'standard' | 'normal' | 'emergency' })
                }
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              >
                <option value="normal">normal</option>
                <option value="standard">standard</option>
                <option value="emergency">emergency</option>
              </select>
              <input
                required
                type="datetime-local"
                value={chgForm.plannedStart}
                onChange={(e) => setChgForm({ ...chgForm, plannedStart: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono"
              />
              <input
                required
                type="datetime-local"
                value={chgForm.plannedEnd}
                onChange={(e) => setChgForm({ ...chgForm, plannedEnd: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono"
              />
              <input
                required
                placeholder="Rollback Plan *"
                value={chgForm.rollbackPlan}
                onChange={(e) => setChgForm({ ...chgForm, rollbackPlan: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              />
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
              >
                <Plus className="h-3.5 w-3.5" /> Ajukan Change
              </button>
            </form>
          )}
          <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/60">
            {(changesQuery.data?.data ?? []).map((c) => (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                <div>
                  <span className="font-mono text-sky-300 mr-2">
                    CHG-{String(c.number).padStart(4, '0')}
                  </span>
                  <span className="font-medium">{c.title}</span>
                  <span className="ml-2 text-slate-400">
                    ({c.type} / {c.risk})
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {canEdit && c.status === 'draft' && (
                    <button
                      type="button"
                      onClick={() => transitionChangeMutation.mutate({ id: c.id, status: 'approved' })}
                      className="rounded border border-emerald-500/40 px-2 py-0.5 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
                    >
                      Approve
                    </button>
                  )}
                  {canEdit && (c.status === 'approved' || (c.status === 'draft' && c.type === 'emergency')) && (
                    <button
                      type="button"
                      onClick={() => transitionChangeMutation.mutate({ id: c.id, status: 'in_progress' })}
                      className="rounded border border-sky-500/40 px-2 py-0.5 text-[11px] text-sky-300 hover:bg-sky-500/20"
                    >
                      Mulai
                    </button>
                  )}
                  {canEdit && c.status === 'in_progress' && (
                    <>
                      <button
                        type="button"
                        onClick={() => transitionChangeMutation.mutate({ id: c.id, status: 'completed' })}
                        className="rounded border border-emerald-500/40 px-2 py-0.5 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
                      >
                        Selesai
                      </button>
                      <button
                        type="button"
                        onClick={() => transitionChangeMutation.mutate({ id: c.id, status: 'rolled_back' })}
                        className="rounded border border-rose-500/40 px-2 py-0.5 text-[11px] text-rose-300 hover:bg-rose-500/20"
                      >
                        Rollback
                      </button>
                    </>
                  )}
                  <StatusBadge status="info" label={c.status.toUpperCase()} />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'cron' && (
        <div className="space-y-4 text-xs">
          {canEdit && (
            <form
              onSubmit={handleCreateCron}
              className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 grid grid-cols-1 gap-2 sm:grid-cols-3"
            >
              <input
                required
                placeholder="Nama Cron Job *"
                value={cronForm.name}
                onChange={(e) => setCronForm({ ...cronForm, name: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              />
              <input
                required
                placeholder="Cron (0 * * * *)"
                value={cronForm.scheduleCron}
                onChange={(e) => setCronForm({ ...cronForm, scheduleCron: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono"
              />
              <button
                type="submit"
                className="rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
              >
                Tambah Cron Monitor
              </button>
            </form>
          )}
          <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/60">
            {(cronQuery.data?.data ?? []).map((cm) => (
              <div key={cm.id} className="flex items-center justify-between px-4 py-2.5">
                <span className="font-medium">{cm.name}</span>
                <span className="font-mono text-slate-400">
                  {cm.scheduleCron} ({cm.timezone})
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'actions' && (
        <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/60 text-xs">
          {(actionsQuery.data?.data ?? []).length === 0 ? (
            <p className="p-4 text-slate-400">Belum ada action item postmortem.</p>
          ) : (
            actionsQuery.data!.data.map((a) => (
              <div key={a.id} className="flex items-center justify-between px-4 py-2.5">
                <span className="font-medium">{a.title}</span>
                <div className="flex items-center gap-2 font-mono">
                  <span className="text-slate-400">{a.dueDate.slice(0, 10)}</span>
                  {canEdit && a.status !== 'done' && (
                    <button
                      type="button"
                      onClick={() => updateActionMutation.mutate({ id: a.id, status: 'done' })}
                      className="rounded border border-emerald-500/40 px-2 py-0.5 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
                    >
                      Selesai
                    </button>
                  )}
                  <StatusBadge status={a.status === 'done' ? 'resolved' : 'warning'} label={a.status} />
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
