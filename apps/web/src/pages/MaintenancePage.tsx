import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Plus } from 'lucide-react';
import { apiFetch, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { EmptyState, ErrorState, LoadingSkeleton, StatusBadge, useToast } from '../components/ui';

interface MaintenanceRow {
  id: string;
  name: string;
  startsAt: string;
  endsAt: string;
  scope: string;
  suppressAlerts: boolean;
}

export function MaintenancePage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const qc = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'operator';

  const [name, setName] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [scope, setScope] = useState<'all' | 'asset' | 'monitor'>('all');

  const query = useQuery({
    queryKey: ['maintenance-windows'],
    queryFn: () => apiFetch<{ data: MaintenanceRow[] }>('/api/v1/maintenance-windows'),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/maintenance-windows', {
        method: 'POST',
        body: JSON.stringify({
          name,
          startsAt: new Date(startsAt).toISOString(),
          endsAt: new Date(endsAt).toISOString(),
          scope,
          suppressAlerts: true,
        }),
      }),
    onSuccess: () => {
      pushToast('Maintenance window dibuat', 'success');
      setName('');
      setStartsAt('');
      setEndsAt('');
      qc.invalidateQueries({ queryKey: ['maintenance-windows'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal membuat maintenance', 'error');
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    createMutation.mutate();
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold">Maintenance Windows</h1>
        <p className="text-xs text-slate-400">
          Jadwalkan jendela pemeliharaan untuk menekan alert palsu selama maintenance.
        </p>
      </div>

      {canEdit && (
        <form
          onSubmit={onSubmit}
          className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 grid grid-cols-1 gap-2 sm:grid-cols-5 text-xs"
        >
          <input
            required
            placeholder="Nama Maintenance *"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2"
          />
          <input
            required
            type="datetime-local"
            value={startsAt}
            onChange={(e) => setStartsAt(e.target.value)}
            className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-mono"
          />
          <input
            required
            type="datetime-local"
            value={endsAt}
            onChange={(e) => setEndsAt(e.target.value)}
            className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-mono"
          />
          <select
            value={scope}
            onChange={(e) => setScope(e.target.value as 'all' | 'asset' | 'monitor')}
            className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2"
          >
            <option value="all">Semua (all)</option>
            <option value="asset">Per Asset</option>
            <option value="monitor">Per Monitor</option>
          </select>
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1 rounded-lg bg-sky-600 px-3 py-2 font-medium text-white hover:bg-sky-500"
          >
            <Plus className="h-3.5 w-3.5" /> Jadwalkan
          </button>
        </form>
      )}

      {query.isLoading ? (
        <LoadingSkeleton rows={3} />
      ) : query.isError ? (
        <ErrorState onRetry={() => query.refetch()} />
      ) : (query.data?.data ?? []).length === 0 ? (
        <EmptyState
          title="Belum ada maintenance window"
          description="Tambahkan jadwal maintenance jika ada pekerjaan terencana."
        />
      ) : (
        <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/60 text-xs">
          {(query.data?.data ?? []).map((m) => (
            <div key={m.id} className="flex items-center justify-between px-4 py-3">
              <div className="flex items-center gap-3">
                <CalendarClock className="h-4 w-4 text-sky-400" />
                <div>
                  <p className="font-medium text-slate-100">{m.name}</p>
                  <p className="font-mono text-[11px] text-slate-400">
                    {new Date(m.startsAt).toLocaleString('id-ID')} →{' '}
                    {new Date(m.endsAt).toLocaleString('id-ID')}
                  </p>
                </div>
              </div>
              <StatusBadge status="info" label={`scope: ${m.scope}`} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
