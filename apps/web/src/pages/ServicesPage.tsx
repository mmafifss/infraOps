import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Background,
  Controls,
  MarkerType,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import dagre from '@dagrejs/dagre';
import { Link2, Network, Plus, X } from 'lucide-react';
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
      edges.push({
        id: `${depId}->${s.id}`,
        source: depId,
        target: s.id,
        animated: true,
        selectable: true,
        interactionWidth: 24,
        markerEnd: { type: MarkerType.ArrowClosed, color: '#38bdf8' },
        style: { stroke: '#38bdf8', strokeWidth: 2.5, cursor: 'pointer' },
      });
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
  const [depForm, setDepForm] = useState({ serviceId: '', dependsOnServiceId: '' });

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

  const addDepMutation = useMutation({
    mutationFn: (vars: { serviceId: string; dependsOnServiceId: string }) =>
      apiFetch(`/api/v1/services/${vars.serviceId}/dependencies`, {
        method: 'POST',
        body: JSON.stringify({ dependsOnServiceId: vars.dependsOnServiceId }),
      }),
    onSuccess: () => {
      pushToast('Dependensi antar service terhubung', 'success');
      setDepForm({ serviceId: '', dependsOnServiceId: '' });
      qc.invalidateQueries({ queryKey: ['services'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal menghubungkan dependensi', 'error');
    },
  });

  const removeDepMutation = useMutation({
    mutationFn: (vars: { serviceId: string; depId: string }) =>
      apiFetch(`/api/v1/services/${vars.serviceId}/dependencies/${vars.depId}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      pushToast('Dependensi dihapus', 'info');
      qc.invalidateQueries({ queryKey: ['services'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal menghapus dependensi', 'error');
    },
  });

  const updateStatusMutation = useMutation({
    mutationFn: (vars: { id: string; currentState: string }) =>
      apiFetch(`/api/v1/services/${vars.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ currentState: vars.currentState }),
      }),
    onSuccess: () => {
      pushToast('Status service diperbarui', 'success');
      qc.invalidateQueries({ queryKey: ['services'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal mengubah status', 'error');
    },
  });

  const handleConnect = (conn: Connection) => {
    if (!canEdit || !conn.source || !conn.target || conn.source === conn.target) return;
    addDepMutation.mutate({ serviceId: conn.target, dependsOnServiceId: conn.source });
  };

  const handleEdgeClick = (_e: unknown, edge: Edge) => {
    if (!canEdit) return;
    removeDepMutation.mutate({ serviceId: edge.target, depId: edge.source });
  };

  const handleEdgesDelete = (deletedEdges: Edge[]) => {
    if (!canEdit) return;
    for (const edge of deletedEdges) {
      removeDepMutation.mutate({ serviceId: edge.target, depId: edge.source });
    }
  };

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  useEffect(() => {
    const svcs = query.data?.data ?? [];
    if (svcs.length === 0) {
      setNodes([]);
      setEdges([]);
      return;
    }
    const laidOut = layoutGraph(svcs);
    let saved: Record<string, { x: number; y: number }> = {};
    try {
      saved = JSON.parse(localStorage.getItem('infraops_service_positions') ?? '{}') as Record<
        string,
        { x: number; y: number }
      >;
    } catch {
      saved = {};
    }
    setNodes(
      laidOut.nodes.map((n) => (saved[n.id] ? { ...n, position: saved[n.id]! } : n)),
    );
    setEdges(laidOut.edges);
  }, [query.data?.data, setNodes, setEdges]);

  const handleNodeDragStop = (_e: unknown, node: Node) => {
    try {
      const saved = JSON.parse(localStorage.getItem('infraops_service_positions') ?? '{}') as Record<
        string,
        { x: number; y: number }
      >;
      saved[node.id] = node.position;
      localStorage.setItem('infraops_service_positions', JSON.stringify(saved));
    } catch {
      // ignore storage errors
    }
  };

  const resetLayout = () => {
    localStorage.removeItem('infraops_service_positions');
    const laidOut = layoutGraph(query.data?.data ?? []);
    setNodes(laidOut.nodes);
    setEdges(laidOut.edges);
  };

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

      {canEdit && (query.data?.data ?? []).length >= 2 && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (depForm.serviceId && depForm.dependsOnServiceId && depForm.serviceId !== depForm.dependsOnServiceId) {
              addDepMutation.mutate(depForm);
            }
          }}
          className="rounded-xl border border-slate-800 bg-slate-900/50 p-3 grid grid-cols-1 gap-2 sm:grid-cols-4 text-xs items-center"
        >
          <select
            required
            value={depForm.serviceId}
            onChange={(e) => setDepForm({ ...depForm, serviceId: e.target.value })}
            className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
          >
            <option value="">-- Service Terdampak --</option>
            {(query.data?.data ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <span className="text-center text-slate-400">bergantung pada →</span>
          <select
            required
            value={depForm.dependsOnServiceId}
            onChange={(e) => setDepForm({ ...depForm, dependsOnServiceId: e.target.value })}
            className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
          >
            <option value="">-- Service Sumber --</option>
            {(query.data?.data ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 font-medium text-sky-300 hover:bg-sky-500/20"
          >
            <Link2 className="h-3.5 w-3.5" /> Hubungkan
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
            <ReactFlow
              nodes={nodes}
              edges={edges}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onNodeDragStop={handleNodeDragStop}
              onConnect={handleConnect}
              onEdgeClick={handleEdgeClick}
              onEdgesDelete={handleEdgesDelete}
              nodesDraggable
              elementsSelectable
              fitView
            >
              <Background color="#1e293b" gap={16} />
              <Controls />
            </ReactFlow>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
            {canEdit ? (
              <span>
                Tip: Geser kotak service untuk mengatur posisi, tarik garis dari titik bawah ke titik atas untuk menghubungkan dependensi, atau klik garis untuk menghapusnya.
              </span>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={resetLayout}
              className="rounded border border-slate-800 px-2 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            >
              Reset Tata Letak
            </button>
          </div>

          <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/60 text-xs">
            {(query.data?.data ?? []).map((s) => {
              const svcMap = new Map((query.data?.data ?? []).map((item) => [item.id, item.name]));
              return (
                <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <Network className="h-4 w-4 text-sky-400" />
                    <span className="font-semibold text-slate-100">{s.name}</span>
                    <span className="font-mono text-slate-400">[{s.tier}]</span>
                    {s.dependsOn.map((depId) => (
                      <span
                        key={depId}
                        className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-300"
                      >
                        <span>← {svcMap.get(depId) ?? depId.slice(0, 6)}</span>
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => removeDepMutation.mutate({ serviceId: s.id, depId })}
                            className="text-slate-400 hover:text-rose-400"
                            title="Hapus dependensi"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    {canEdit && (
                      <select
                        value={s.currentState}
                        onChange={(e) =>
                          updateStatusMutation.mutate({ id: s.id, currentState: e.target.value })
                        }
                        className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-200"
                      >
                        <option value="operational">operational</option>
                        <option value="degraded">degraded</option>
                        <option value="outage">outage</option>
                        <option value="unknown">unknown</option>
                      </select>
                    )}
                    <StatusBadge
                      status={
                        s.currentState === 'operational'
                          ? 'up'
                          : s.currentState === 'degraded'
                            ? 'degraded'
                            : 'down'
                      }
                      label={s.currentState.toUpperCase()}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
