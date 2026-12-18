import { useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { Activity, Server, ShieldAlert } from 'lucide-react';
import {
  AlertBanner,
  DataTable,
  EmptyState,
  ErrorState,
  KpiCard,
  LoadingSkeleton,
  SlideOver,
  StatusBadge,
  useToast,
} from '../components/ui';

interface DemoRow {
  id: string;
  hostname: string;
  ip: string;
  status: string;
  latencyMs: number;
}

const DEMO_DATA: DemoRow[] = [
  { id: '1', hostname: 'prod-api-01', ip: '10.10.1.15', status: 'up', latencyMs: 12 },
  { id: '2', hostname: 'prod-db-01', ip: '10.10.1.20', status: 'degraded', latencyMs: 340 },
  { id: '3', hostname: 'edge-gw-02', ip: '10.10.0.1', status: 'down', latencyMs: 0 },
];

const COLUMNS: ColumnDef<DemoRow, unknown>[] = [
  { accessorKey: 'hostname', header: 'Hostname' },
  {
    accessorKey: 'ip',
    header: 'IP Address',
    cell: ({ row }) => <span className="font-mono text-sky-300">{row.original.ip}</span>,
  },
  {
    accessorKey: 'status',
    header: 'Status',
    cell: ({ row }) => <StatusBadge status={row.original.status} />,
  },
  {
    accessorKey: 'latencyMs',
    header: 'Latency',
    cell: ({ row }) => <span className="font-mono">{row.original.latencyMs} ms</span>,
  },
];

export function DevComponentsPage() {
  const { pushToast } = useToast();
  const [selected, setSelected] = useState<DemoRow | null>(null);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-lg font-semibold">UI Component Kit (/dev/components)</h1>
        <p className="text-xs text-slate-400">
          Referensi komponen standar InfraOps Hub (dark-first, monospace untuk IP/token/port).
        </p>
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-300">AlertBanner & Toast</h2>
        <AlertBanner
          tone="critical"
          title="Contoh Insiden Kritis"
          description="Monitor edge-gw-02 gagal 3x berturut-turut."
          action={
            <button
              type="button"
              onClick={() => pushToast('Notifikasi test berhasil dikirim', 'success')}
              className="rounded-lg bg-rose-500/20 px-3 py-1 text-xs font-medium hover:bg-rose-500/30"
            >
              Test Toast
            </button>
          }
        />
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-300">KpiCard</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <KpiCard
            title="Monitor Aktif"
            value="42"
            subtitle="40 UP • 1 DEGRADED • 1 DOWN"
            icon={<Activity className="h-4 w-4" />}
            tone="success"
          />
          <KpiCard
            title="Alert Firing"
            value="2"
            subtitle="1 Critical • 1 Warning"
            icon={<ShieldAlert className="h-4 w-4" />}
            tone="danger"
          />
          <KpiCard
            title="Uptime 30 Hari"
            value="99.94%"
            subtitle="Tanpa maintenance window"
            icon={<Server className="h-4 w-4" />}
          />
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-300">StatusBadge</h2>
        <div className="flex flex-wrap gap-2">
          {['up', 'down', 'degraded', 'unknown', 'firing', 'acknowledged', 'resolved', 'suppressed', 'used', 'reserved', 'available'].map(
            (s) => (
              <StatusBadge key={s} status={s} />
            ),
          )}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-300">DataTable + SlideOver</h2>
        <DataTable
          data={DEMO_DATA}
          columns={COLUMNS}
          searchPlaceholder="Cari hostname atau IP..."
          onRowClick={(row) => setSelected(row)}
        />
      </section>

      <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="space-y-2">
          <h3 className="text-xs font-medium text-slate-400">Loading Skeleton</h3>
          <LoadingSkeleton rows={3} />
        </div>
        <div className="space-y-2">
          <h3 className="text-xs font-medium text-slate-400">Empty State</h3>
          <EmptyState />
        </div>
        <div className="space-y-2">
          <h3 className="text-xs font-medium text-slate-400">Error State</h3>
          <ErrorState onRetry={() => pushToast('Mengulang permintaan...', 'info')} />
        </div>
      </section>

      <SlideOver
        open={selected !== null}
        onClose={() => setSelected(null)}
        title={selected?.hostname ?? ''}
        subtitle={selected?.ip}
      >
        <p className="text-xs text-slate-300">
          Detail slide-over untuk <span className="font-mono">{selected?.hostname}</span>.
        </p>
      </SlideOver>
    </div>
  );
}
