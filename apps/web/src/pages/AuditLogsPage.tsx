import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileSearch } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { ErrorState, LoadingSkeleton } from '../components/ui';

interface AuditRow {
  id: string;
  at: string;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  ip: string | null;
  diff: Record<string, unknown> | null;
}

export function AuditLogsPage() {
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: ['audit-logs', page],
    queryFn: () =>
      apiFetch<{ data: AuditRow[]; meta: { total: number; page_size: number } }>(
        `/api/v1/audit-logs?page=${page}&page_size=25`,
      ),
  });

  const rows = query.data?.data ?? [];
  const total = query.data?.meta.total ?? 0;
  const maxPage = Math.max(1, Math.ceil(total / 25));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold flex items-center gap-2">
            <FileSearch className="h-5 w-5 text-sky-400" />
            <span>Audit Log</span>
          </h1>
          <p className="text-xs text-slate-400">
            Catatan seluruh aktivitas mutasi pengguna & API pada InfraOps Hub ({total} entri).
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="rounded-lg border border-slate-800 px-3 py-1.5 disabled:opacity-40"
          >
            Sebelumnya
          </button>
          <span className="text-slate-400">
            Hal {page} / {maxPage}
          </span>
          <button
            type="button"
            disabled={page >= maxPage}
            onClick={() => setPage((p) => Math.min(maxPage, p + 1))}
            className="rounded-lg border border-slate-800 px-3 py-1.5 disabled:opacity-40"
          >
            Berikutnya
          </button>
        </div>
      </div>

      {query.isLoading ? (
        <LoadingSkeleton rows={6} />
      ) : query.isError ? (
        <ErrorState onRetry={() => query.refetch()} />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/60">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 text-slate-400">
              <tr>
                <th className="px-4 py-2.5">Waktu</th>
                <th className="px-4 py-2.5">Aksi</th>
                <th className="px-4 py-2.5">Entitas</th>
                <th className="px-4 py-2.5">IP</th>
                <th className="px-4 py-2.5">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {rows.map((r) => (
                <tr key={r.id} className="hover:bg-slate-800/30">
                  <td className="px-4 py-2 font-mono text-slate-400 whitespace-nowrap">
                    {new Date(r.at).toLocaleString('id-ID')}
                  </td>
                  <td className="px-4 py-2 font-mono text-sky-300">{r.action}</td>
                  <td className="px-4 py-2 font-mono text-slate-300">
                    {r.entityType}
                    {r.entityId ? `:${r.entityId.slice(0, 8)}` : ''}
                  </td>
                  <td className="px-4 py-2 font-mono text-slate-400">{r.ip ?? '-'}</td>
                  <td className="px-4 py-2 font-mono text-[11px] text-slate-400 max-w-md truncate">
                    {r.diff ? JSON.stringify(r.diff) : '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
