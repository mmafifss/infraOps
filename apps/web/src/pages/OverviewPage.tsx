import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, BellRing, Lock, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { apiFetch } from '../lib/api';
import { AlertBanner, EmptyState, ErrorState, KpiCard, LoadingSkeleton, StatusBadge } from '../components/ui';

interface OverviewResponse {
  data: {
    monitorsTotal: number;
    monitorsUp: number;
    monitorsDown: number;
    monitorsDegraded: number;
    sslExpiringCount: number;
    activeAlertsCount: number;
    criticalAlertsCount: number;
    uptime30dPct: number | null;
    recentAlerts: Array<{
      id: string;
      severity: string;
      state: string;
      title: string;
      firstFiredAt: string;
    }>;
    downMonitors: Array<{
      id: string;
      name: string;
      target: string;
    }>;
  };
}

export function OverviewPage() {
  const qc = useQueryClient();

  const overviewQuery = useQuery({
    queryKey: ['overview'],
    queryFn: () => apiFetch<OverviewResponse>('/api/v1/overview'),
    refetchInterval: 30_000,
  });

  useEffect(() => {
    const es = new EventSource('/api/v1/stream', { withCredentials: true });
    const refresh = () => {
      qc.invalidateQueries({ queryKey: ['overview'] });
    };
    es.addEventListener('monitor.updated', refresh);
    es.addEventListener('alert.updated', refresh);
    return () => es.close();
  }, [qc]);

  const d = overviewQuery.data?.data;

  if (overviewQuery.isError) {
    return <ErrorState onRetry={() => overviewQuery.refetch()} />;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold">Dashboard Overview</h1>
        <p className="text-xs text-slate-400">
          Ringkasan kesehatan infrastruktur, uptime 30 hari, SSL, dan alert aktif.
        </p>
      </div>

      {d && d.criticalAlertsCount > 0 && (
        <AlertBanner
          tone="critical"
          title={`${d.criticalAlertsCount} Alert Kritis Sedang Aktif`}
          description="Segera periksa dan lakukan acknowledge/penanganan pada halaman Alerts."
          action={
            <Link
              to="/alerts"
              className="rounded-lg bg-rose-500/25 px-3 py-1 text-xs font-medium hover:bg-rose-500/35"
            >
              Lihat Alerts
            </Link>
          }
        />
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          title="Monitor UP / Total"
          value={d ? `${d.monitorsUp} / ${d.monitorsTotal}` : '—'}
          subtitle={d ? `${d.monitorsDown} DOWN • ${d.monitorsDegraded} DEGRADED` : undefined}
          icon={<Activity className="h-4 w-4" />}
          tone={d && d.monitorsDown > 0 ? 'danger' : 'success'}
          loading={overviewQuery.isLoading}
        />
        <KpiCard
          title="Alert Aktif"
          value={d?.activeAlertsCount ?? '—'}
          subtitle={d ? `${d.criticalAlertsCount} Critical` : undefined}
          icon={<BellRing className="h-4 w-4" />}
          tone={d && d.activeAlertsCount > 0 ? 'warning' : 'default'}
          loading={overviewQuery.isLoading}
        />
        <KpiCard
          title="SSL Segera Expired (≤30h)"
          value={d?.sslExpiringCount ?? '—'}
          icon={<Lock className="h-4 w-4" />}
          tone={d && d.sslExpiringCount > 0 ? 'warning' : 'default'}
          loading={overviewQuery.isLoading}
        />
        <KpiCard
          title="Uptime 30 Hari"
          value={d?.uptime30dPct !== null && d?.uptime30dPct !== undefined ? `${d.uptime30dPct}%` : '—'}
          subtitle="Di luar maintenance window"
          icon={<ShieldCheck className="h-4 w-4" />}
          loading={overviewQuery.isLoading}
        />
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-3">
          <h2 className="text-sm font-semibold">Alert Terbaru</h2>
          {overviewQuery.isLoading ? (
            <LoadingSkeleton rows={3} />
          ) : (d?.recentAlerts ?? []).length === 0 ? (
            <EmptyState title="Tidak ada alert aktif" description="Semua monitor berjalan normal." />
          ) : (
            <div className="divide-y divide-slate-800 text-xs">
              {d!.recentAlerts.map((a) => (
                <div key={a.id} className="flex items-center justify-between py-2.5">
                  <div className="flex items-center gap-2">
                    <StatusBadge status={a.severity} />
                    <span className="font-medium text-slate-100">{a.title}</span>
                  </div>
                  <StatusBadge status={a.state} />
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-3">
          <h2 className="text-sm font-semibold">Monitor DOWN</h2>
          {overviewQuery.isLoading ? (
            <LoadingSkeleton rows={3} />
          ) : (d?.downMonitors ?? []).length === 0 ? (
            <EmptyState title="Semua monitor UP" description="Tidak ada target yang down saat ini." />
          ) : (
            <div className="divide-y divide-slate-800 text-xs">
              {d!.downMonitors.map((m) => (
                <div key={m.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <p className="font-medium text-slate-100">{m.name}</p>
                    <p className="font-mono text-[11px] text-slate-400">{m.target}</p>
                  </div>
                  <StatusBadge status="down" />
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
