import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ShieldAlert } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { EmptyState, ErrorState, LoadingSkeleton, SlideOver, StatusBadge } from '../components/ui';

interface LogRow {
  id: string;
  assetId: string | null;
  source: string;
  level: string;
  eventType: string;
  sourceIp: string | null;
  destPort: number | null;
  statusCode: number | null;
  message: string;
  occurredAt: string;
}

interface LogStatsResponse {
  data: {
    hourly5xx: Array<{ hour: string; total: number }>;
    topBruteIps: Array<{ ip: string; attempts: number }>;
  };
}

interface CorrelationResponse {
  data: {
    recorded: boolean;
    finding: string | null;
    rules: Array<{
      id: string;
      serviceName: string;
      protocol: string;
      portStart: number;
      portEnd: number;
      sourceCidr: string;
      justification: string;
      status: string;
    }>;
  };
}

export function LogsPage() {
  const [sourceFilter, setSourceFilter] = useState('');
  const [eventFilter, setEventFilter] = useState('');
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<LogRow | null>(null);

  const logsQuery = useQuery({
    queryKey: ['logs', sourceFilter, eventFilter, q],
    queryFn: () => {
      const p = new URLSearchParams({ page_size: '50' });
      if (sourceFilter) p.set('source', sourceFilter);
      if (eventFilter) p.set('event_type', eventFilter);
      if (q.trim()) p.set('q', q.trim());
      return apiFetch<{ data: LogRow[] }>(`/api/v1/logs?${p.toString()}`);
    },
  });

  const statsQuery = useQuery({
    queryKey: ['logs', 'stats'],
    queryFn: () => apiFetch<LogStatsResponse>('/api/v1/logs/stats'),
  });

  const correlateQuery = useQuery({
    queryKey: ['logs', 'correlate', selected?.assetId, selected?.destPort],
    queryFn: () =>
      apiFetch<CorrelationResponse>(
        `/api/v1/logs/correlate-firewall?asset_id=${selected!.assetId}&port=${selected!.destPort}`,
      ),
    enabled: Boolean(selected?.assetId && selected?.destPort),
  });

  const chartData = (statsQuery.data?.data.hourly5xx ?? []).map((h) => ({
    hour: new Date(h.hour).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }),
    total: Number(h.total),
  }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold">Logs & Keamanan</h1>
        <p className="text-xs text-slate-400">
          Pantau error 5xx per jam, top IP brute-force, log viewer monospace, dan korelasi firewall D5.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <h2 className="text-xs font-semibold text-slate-300 mb-3">HTTP 5xx per Jam (24 Jam)</h2>
          {chartData.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center">Belum ada data 5xx.</p>
          ) : (
            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData}>
                  <XAxis dataKey="hour" tick={{ fontSize: 10, fill: '#94a3b8' }} />
                  <YAxis tick={{ fontSize: 10, fill: '#94a3b8' }} width={30} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#020617',
                      borderColor: '#1e293b',
                      fontSize: 11,
                    }}
                  />
                  <Bar dataKey="total" name="5xx" fill="#f43f5e" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
            <ShieldAlert className="h-4 w-4 text-rose-400" />
            <span>Top IP Brute Force</span>
          </div>
          {(statsQuery.data?.data.topBruteIps ?? []).length === 0 ? (
            <p className="text-xs text-slate-500 py-4">Tidak ada aktivitas brute force.</p>
          ) : (
            <div className="divide-y divide-slate-800 text-xs">
              {statsQuery.data!.data.topBruteIps.map((item) => (
                <div key={item.ip} className="flex justify-between py-1.5 font-mono">
                  <span className="text-rose-300">{item.ip}</span>
                  <span className="text-slate-300">{item.attempts}x</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-2 text-xs">
        <select
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
          className="rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5"
        >
          <option value="">Semua Sumber</option>
          {['nginx', 'apache', 'ssh', 'firewall', 'syslog', 'other'].map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select
          value={eventFilter}
          onChange={(e) => setEventFilter(e.target.value)}
          className="rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5"
        >
          <option value="">Semua Event</option>
          {['http_5xx', 'http_4xx_burst', 'brute_force', 'port_scan', 'other'].map((e) => (
            <option key={e} value={e}>
              {e}
            </option>
          ))}
        </select>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Filter pesan log..."
          className="rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 flex-1 max-w-xs"
        />
      </div>

      {logsQuery.isLoading ? (
        <LoadingSkeleton rows={5} />
      ) : logsQuery.isError ? (
        <ErrorState onRetry={() => logsQuery.refetch()} />
      ) : (logsQuery.data?.data ?? []).length === 0 ? (
        <EmptyState title="Belum ada log event" description="Kirim log ke POST /api/v1/logs/ingest." />
      ) : (
        <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-slate-950 font-mono text-[11px]">
          {(logsQuery.data?.data ?? []).map((log) => (
            <button
              key={log.id}
              type="button"
              onClick={() => setSelected(log)}
              className="flex w-full items-start gap-3 px-3 py-2 text-left hover:bg-slate-900/70"
            >
              <span className="shrink-0 text-slate-500">
                {new Date(log.occurredAt).toLocaleTimeString('id-ID')}
              </span>
              <StatusBadge
                status={log.level === 'error' ? 'critical' : log.level === 'warn' ? 'warning' : 'info'}
                label={log.source}
              />
              {log.destPort && <span className="text-sky-400">:{log.destPort}</span>}
              <span className="flex-1 break-all text-slate-200">{log.message}</span>
            </button>
          ))}
        </div>
      )}

      <SlideOver
        open={selected !== null}
        onClose={() => setSelected(null)}
        title="Detail Log & Korelasi Firewall (D5)"
        subtitle={selected?.occurredAt}
      >
        {selected && (
          <div className="space-y-4 text-xs">
            <pre className="whitespace-pre-wrap rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-slate-200">
              {selected.message}
            </pre>

            {selected.assetId && selected.destPort ? (
              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-2">
                <h3 className="font-semibold text-slate-200">
                  Korelasi Firewall (Port {selected.destPort})
                </h3>
                {correlateQuery.isLoading ? (
                  <LoadingSkeleton rows={2} />
                ) : correlateQuery.data?.data.recorded ? (
                  correlateQuery.data.data.rules.map((r) => (
                    <div key={r.id} className="rounded border border-emerald-500/30 bg-emerald-950/20 p-2.5">
                      <p className="font-semibold text-emerald-300">
                        {r.serviceName} ({r.protocol}/{r.portStart}) ← {r.sourceCidr}
                      </p>
                      <p className="text-slate-300 mt-0.5">Justifikasi: {r.justification}</p>
                    </div>
                  ))
                ) : (
                  <div className="rounded border border-rose-500/40 bg-rose-950/30 p-2.5 text-rose-200 font-semibold">
                    {correlateQuery.data?.data.finding ?? 'TIDAK ADA RULE TERCATAT'}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-slate-400">
                Log ini tidak memiliki asset_id dan dest_port untuk korelasi firewall.
              </p>
            )}
          </div>
        )}
      </SlideOver>
    </div>
  );
}
