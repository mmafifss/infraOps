import { useQuery } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { LoadingSkeleton, StatusBadge } from '../components/ui';

interface PublicStatusResponse {
  data: {
    services: Array<{ id: string; name: string; tier: string; currentState: string }>;
    updates: Array<{ id: string; kind: string; message: string; publishedAt: string }>;
  };
}

export function PublicStatusPage() {
  const query = useQuery({
    queryKey: ['public-status'],
    queryFn: () => apiFetch<PublicStatusResponse>('/api/v1/status'),
    refetchInterval: 30_000,
  });

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 px-4 py-10">
      <div className="mx-auto max-w-3xl space-y-8">
        <div className="flex items-center gap-3 border-b border-slate-800 pb-4">
          <ShieldCheck className="h-7 w-7 text-sky-400" />
          <div>
            <h1 className="text-xl font-semibold">Status Layanan — InfraOps Hub</h1>
            <p className="text-xs text-slate-400">Status operasional layanan & pembaruan insiden publik.</p>
          </div>
        </div>

        {query.isLoading ? (
          <LoadingSkeleton rows={4} />
        ) : (
          <>
            <section className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/60">
              {(query.data?.data.services ?? []).length === 0 ? (
                <p className="p-4 text-xs text-slate-400">Belum ada layanan publik.</p>
              ) : (
                query.data!.data.services.map((s) => (
                  <div key={s.id} className="flex items-center justify-between px-4 py-3 text-sm">
                    <span className="font-medium">{s.name}</span>
                    <StatusBadge
                      status={
                        s.currentState === 'operational'
                          ? 'up'
                          : s.currentState === 'outage'
                            ? 'down'
                            : 'degraded'
                      }
                      label={s.currentState.toUpperCase()}
                    />
                  </div>
                ))
              )}
            </section>

            <section className="space-y-3">
              <h2 className="text-sm font-semibold text-slate-300">Pembaruan Terbaru</h2>
              <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/40 text-xs">
                {(query.data?.data.updates ?? []).length === 0 ? (
                  <p className="p-4 text-slate-400">Tidak ada pembaruan insiden.</p>
                ) : (
                  query.data!.data.updates.map((u) => (
                    <div key={u.id} className="px-4 py-3 space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-slate-400">
                        <StatusBadge status="info" label={u.kind.toUpperCase()} />
                        <span>{new Date(u.publishedAt).toLocaleString('id-ID')}</span>
                      </div>
                      <p className="text-slate-200">{u.message}</p>
                    </div>
                  ))
                )}
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
