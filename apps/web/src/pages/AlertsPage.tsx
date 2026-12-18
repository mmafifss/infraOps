import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Check, CheckCheck, Flame, Send } from 'lucide-react';
import { apiFetch, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { EmptyState, ErrorState, LoadingSkeleton, StatusBadge, useToast } from '../components/ui';

interface AlertRow {
  id: string;
  source: string;
  severity: string;
  title: string;
  state: string;
  firstFiredAt: string;
  lastFiredAt: string;
}

interface ChannelRow {
  id: string;
  name: string;
  type: string;
  minSeverity: string;
  isActive: boolean;
}

export function AlertsPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const canEdit = user?.role === 'admin' || user?.role === 'operator';
  const isAdmin = user?.role === 'admin';

  const [stateFilter, setStateFilter] = useState('');
  const [chName, setChName] = useState('');
  const [chType, setChType] = useState<'telegram' | 'discord' | 'webhook' | 'whatsapp_fonnte'>(
    'telegram',
  );
  const [chTargetA, setChTargetA] = useState('');
  const [chTargetB, setChTargetB] = useState('');

  const alertsQuery = useQuery({
    queryKey: ['alerts', stateFilter],
    queryFn: () => {
      const qs = stateFilter ? `?state=${stateFilter}` : '';
      return apiFetch<{ data: AlertRow[] }>(`/api/v1/alerts${qs}`);
    },
  });

  const channelsQuery = useQuery({
    queryKey: ['notification-channels'],
    queryFn: () => apiFetch<{ data: ChannelRow[] }>('/api/v1/notification-channels'),
    enabled: isAdmin,
  });

  const ackMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/alerts/${id}/ack`, { method: 'POST' }),
    onSuccess: () => {
      pushToast('Alert di-acknowledge', 'success');
      qc.invalidateQueries({ queryKey: ['alerts'] });
    },
  });

  const resolveMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/alerts/${id}/resolve`, { method: 'POST' }),
    onSuccess: () => {
      pushToast('Alert ditandai resolved', 'success');
      qc.invalidateQueries({ queryKey: ['alerts'] });
    },
  });

  const createIncidentMutation = useMutation({
    mutationFn: (alert: AlertRow) =>
      apiFetch('/api/v1/incidents', {
        method: 'POST',
        body: JSON.stringify({
          title: alert.title,
          category: alert.source,
          sourceAlertId: alert.id,
        }),
      }),
    onSuccess: () => {
      pushToast('Insiden dibuat dari alert', 'success');
      navigate('/incidents');
    },
  });

  const createChannelMutation = useMutation({
    mutationFn: () => {
      const config =
        chType === 'telegram'
          ? { type: 'telegram', botToken: chTargetA, chatId: chTargetB }
          : chType === 'whatsapp_fonnte'
            ? { type: 'whatsapp_fonnte', token: chTargetA, target: chTargetB }
            : chType === 'discord'
              ? { type: 'discord', webhookUrl: chTargetA }
              : { type: 'webhook', url: chTargetA };
      return apiFetch('/api/v1/notification-channels', {
        method: 'POST',
        body: JSON.stringify({ name: chName, minSeverity: 'warning', config }),
      });
    },
    onSuccess: () => {
      pushToast('Channel notifikasi ditambahkan', 'success');
      setChName('');
      setChTargetA('');
      setChTargetB('');
      qc.invalidateQueries({ queryKey: ['notification-channels'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal menambah channel', 'error');
    },
  });

  const testChannelMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/v1/notification-channels/${id}/test`, { method: 'POST' }),
    onSuccess: () => pushToast('Notifikasi test terkirim!', 'success'),
    onError: (err) =>
      pushToast(err instanceof ApiRequestError ? err.message : 'Test kirim gagal', 'error'),
  });

  const handleAddChannel = (e: FormEvent) => {
    e.preventDefault();
    createChannelMutation.mutate();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Alert & Notifikasi</h1>
          <p className="text-xs text-slate-400">
            Pantau alert aktif, acknowledge/resolve, dan kelola channel notifikasi.
          </p>
        </div>
        <select
          value={stateFilter}
          onChange={(e) => setStateFilter(e.target.value)}
          className="rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs"
        >
          <option value="">Semua Status</option>
          <option value="firing">firing</option>
          <option value="acknowledged">acknowledged</option>
          <option value="suppressed">suppressed</option>
          <option value="resolved">resolved</option>
        </select>
      </div>

      {alertsQuery.isLoading ? (
        <LoadingSkeleton rows={4} />
      ) : alertsQuery.isError ? (
        <ErrorState onRetry={() => alertsQuery.refetch()} />
      ) : (alertsQuery.data?.data ?? []).length === 0 ? (
        <EmptyState title="Tidak ada alert" description="Semua sistem dalam kondisi normal." />
      ) : (
        <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/60 text-xs">
          {(alertsQuery.data?.data ?? []).map((a) => (
            <div key={a.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <StatusBadge status={a.severity} />
                  <StatusBadge status={a.state} />
                  <span className="font-semibold text-slate-100">{a.title}</span>
                </div>
                <p className="text-[11px] text-slate-400 font-mono">
                  Source: {a.source} • Pertama: {new Date(a.firstFiredAt).toLocaleString('id-ID')}
                </p>
              </div>
              {canEdit && a.state !== 'resolved' && (
                <div className="flex items-center gap-2">
                  {a.state === 'firing' && (
                    <button
                      type="button"
                      onClick={() => ackMutation.mutate(a.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 px-2.5 py-1 text-amber-200 hover:bg-amber-500/20"
                    >
                      <Check className="h-3.5 w-3.5" /> Ack
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => resolveMutation.mutate(a.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 px-2.5 py-1 text-emerald-200 hover:bg-emerald-500/20"
                  >
                    <CheckCheck className="h-3.5 w-3.5" /> Resolve
                  </button>
                  <button
                    type="button"
                    onClick={() => createIncidentMutation.mutate(a)}
                    className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 px-2.5 py-1 text-sky-200 hover:bg-sky-500/20"
                  >
                    <Flame className="h-3.5 w-3.5" /> Buat Insiden
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {isAdmin && (
        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Bell className="h-4 w-4 text-sky-400" />
            <span>Channel Notifikasi</span>
          </div>

          <form onSubmit={handleAddChannel} className="grid grid-cols-1 gap-2 sm:grid-cols-5 text-xs">
            <input
              required
              placeholder="Nama Channel"
              value={chName}
              onChange={(e) => setChName(e.target.value)}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
            />
            <select
              value={chType}
              onChange={(e) =>
                setChType(
                  e.target.value as 'telegram' | 'discord' | 'webhook' | 'whatsapp_fonnte',
                )
              }
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
            >
              <option value="telegram">Telegram</option>
              <option value="discord">Discord</option>
              <option value="webhook">Generic Webhook</option>
              <option value="whatsapp_fonnte">WhatsApp (Fonnte)</option>
            </select>
            <input
              required
              placeholder={
                chType === 'telegram'
                  ? 'Bot Token'
                  : chType === 'whatsapp_fonnte'
                    ? 'Fonnte Token'
                    : 'Webhook URL'
              }
              value={chTargetA}
              onChange={(e) => setChTargetA(e.target.value)}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono"
            />
            {chType === 'telegram' || chType === 'whatsapp_fonnte' ? (
              <input
                required
                placeholder={chType === 'telegram' ? 'Chat ID' : 'No. WA (628...)'}
                value={chTargetB}
                onChange={(e) => setChTargetB(e.target.value)}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono"
              />
            ) : (
              <div />
            )}
            <button
              type="submit"
              className="rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
            >
              Tambah Channel
            </button>
          </form>

          <div className="divide-y divide-slate-800 rounded-lg border border-slate-800 text-xs">
            {(channelsQuery.data?.data ?? []).map((ch) => (
              <div key={ch.id} className="flex items-center justify-between px-4 py-2.5">
                <div>
                  <span className="font-medium">{ch.name}</span>
                  <span className="ml-2 font-mono text-slate-400">
                    [{ch.type} • min: {ch.minSeverity}]
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => testChannelMutation.mutate(ch.id)}
                  className="inline-flex items-center gap-1 rounded border border-slate-700 px-2.5 py-1 hover:bg-slate-800"
                >
                  <Send className="h-3 w-3" /> Test kirim
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
