import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Background, Controls, ReactFlow, type Edge, type Node } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import dagre from '@dagrejs/dagre';
import { Network, Plus } from 'lucide-react';
import { apiFetch, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { EmptyState, ErrorState, LoadingSkeleton, StatusBadge, useToast } from '../components/ui';

interface ServiceRow {
  id: string;
  name: string;
  tier: string;
  currentState: string;
  statusPageVisible: boolean;
  dependsOn: string[];
}

const STATE_COLOR: Record<string, string> = {
  operational: '#10b981',
  degraded: '#f59e0b',
  outage: '#f43f5e',
  unknown: '#64748b',
};

function layoutGraph(svcs: ServiceRow[]): { nodes: Node[]; edges: Edge[] } {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: 'LR', nodesep: 40, ranksep: 90 });

  for (const s of svcs) {
    g.setNode(s.id, { width: 180, height: 60 });
  }
  const edges: Edge[] = [];
  for (const s of svcs) {
    for (const depId of s.dependsOn) {
      g.setEdge(depId, s.id);
      edges.push({ id: `${depId}->${s.id}`, source: depId, target: s.id, animated: true });
    }
  }
  dagre.layout(g);

  const nodes: Node[] = svcs.map((s) => {
    const pos = g.node(s.id) as { x: number; y: number };
    const color = STATE_COLOR[s.currentState] ?? STATE_COLOR.unknown;
    return {
      id: s.id,
      position: { x: pos.x - 90, y: pos.y - 30 },
      data: { label: `${s.name} (${s.tier.toUpperCase()})` },
      style: {
        background: '#0f172a',
        color: '#f1f5f9',
        border: `2px solid ${color}`,
        borderRadius: 10,
        fontSize: 12,
        padding: 8,
        width: 180,
      },
    };
  });

  return { nodes, edges };
}

export function ServicesPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const qc = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'operator';

  const [name, setName] = useState('');
  const [tier, setTier] = useState<'tier0' | 'tier1' | 'tier2' | 'tier3'>('tier1');
  const [statusPageVisible, setStatusPageVisible] = useState(true);

  const query = useQuery({
    queryKey: ['services'],
    queryFn: () => apiFetch<{ data: ServiceRow[] }>('/api/v1/services'),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/services', {
        method: 'POST',
        body: JSON.stringify({ name, tier, statusPageVisible }),
      }),
    onSuccess: () => {
      pushToast('Service ditambahkan', 'success');
      setName('');
      qc.invalidateQueries({ queryKey: ['services'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal menambah service', 'error');
    },
  });

  const { nodes, edges } = useMemo(
    () => layoutGraph(query.data?.data ?? []),
    [query.data?.data],
  );

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    createMutation.mutate();
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold">Service Catalog & Dependency Map</h1>
        <p className="text-xs text-slate-400">
          Pemetaan layanan bisnis, dependensi antar service, dan status propagasi real-time.
        </p>
      </div>

      {canEdit && (
        <form
          onSubmit={handleCreate}
          className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 grid grid-cols-1 gap-2 sm:grid-cols-4 text-xs"
        >
          <input
            required
            placeholder="Nama Service *"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2"
          />
          <select
            value={tier}
            onChange={(e) => setTier(e.target.value as 'tier0' | 'tier1' | 'tier2' | 'tier3')}
            className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2"
          >
            <option value="tier0">tier0 (Kritis)</option>
            <option value="tier1">tier1</option>
            <option value="tier2">tier2</option>
            <option value="tier3">tier3</option>
          </select>
          <label className="flex items-center gap-2 px-2">
            <input
              type="checkbox"
              checked={statusPageVisible}
              onChange={(e) => setStatusPageVisible(e.target.checked)}
            />
            <span>Tampil di /status</span>
          </label>
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1 rounded-lg bg-sky-600 px-3 py-2 font-medium text-white hover:bg-sky-500"
          >
            <Plus className="h-3.5 w-3.5" /> Tambah Service
          </button>
        </form>
      )}

      {query.isLoading ? (
        <LoadingSkeleton rows={4} />
      ) : query.isError ? (
        <ErrorState onRetry={() => query.refetch()} />
      ) : (query.data?.data ?? []).length === 0 ? (
        <EmptyState title="Belum ada service" description="Tambahkan service untuk melihat graf dependensi." />
      ) : (
        <>
          <div className="hidden md:block h-80 rounded-xl border border-slate-800 bg-slate-950 overflow-hidden">
            <ReactFlow nodes={nodes} edges={edges} fitView>
              <Background color="#1e293b" gap={16} />
              <Controls />
            </ReactFlow>
          </div>

          <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/60 text-xs">
            {(query.data?.data ?? []).map((s) => (
              <div key={s.id} className="flex items-center justify-between px-4 py-3">
                <div className="flex items-center gap-2.5">
                  <Network className="h-4 w-4 text-sky-400" />
                  <span className="font-semibold text-slate-100">{s.name}</span>
                  <span className="font-mono text-slate-400">[{s.tier}]</span>
                </div>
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
            ))}
          </div>
        </>
      )}
    </div>
  );
}
