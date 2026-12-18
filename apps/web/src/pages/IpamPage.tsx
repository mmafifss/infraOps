import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Network, Plus } from 'lucide-react';
import { apiFetch, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { EmptyState, ErrorState, LoadingSkeleton, Modal, StatusBadge, useToast } from '../components/ui';

interface SubnetRow {
  id: string;
  name: string;
  cidr: string;
  vlanId: number | null;
  site: string;
  gateway: string | null;
  capacity: number;
  assignedCount: number;
  utilizationPct: number;
}

interface IpMapCell {
  ipAddress: string;
  status: 'used' | 'reserved' | 'available';
  id: string | null;
  notes: string | null;
}

export function IpamPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const qc = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'operator';

  const [selectedSubnetId, setSelectedSubnetId] = useState<string | null>(null);
  const [showCreateSubnet, setShowCreateSubnet] = useState(false);
  const [subnetForm, setSubnetForm] = useState({
    name: '',
    cidr: '',
    site: 'default',
    vlanId: '',
    gateway: '',
  });
  const [ipForm, setIpForm] = useState({
    ipAddress: '',
    status: 'used' as 'used' | 'reserved' | 'available',
    notes: '',
  });

  const subnetsQuery = useQuery({
    queryKey: ['subnets'],
    queryFn: () => apiFetch<{ data: SubnetRow[] }>('/api/v1/subnets'),
  });

  const activeSubnetId = selectedSubnetId ?? subnetsQuery.data?.data[0]?.id ?? null;

  const subnetDetailQuery = useQuery({
    queryKey: ['subnets', activeSubnetId],
    queryFn: () =>
      apiFetch<{ data: SubnetRow & { ipMap: IpMapCell[] } }>(`/api/v1/subnets/${activeSubnetId}`),
    enabled: activeSubnetId !== null,
  });

  const createSubnetMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/subnets', {
        method: 'POST',
        body: JSON.stringify({
          name: subnetForm.name,
          cidr: subnetForm.cidr,
          site: subnetForm.site || 'default',
          vlanId: subnetForm.vlanId ? Number(subnetForm.vlanId) : null,
          gateway: subnetForm.gateway || null,
        }),
      }),
    onSuccess: () => {
      pushToast('Subnet berhasil dibuat', 'success');
      setShowCreateSubnet(false);
      setSubnetForm({ name: '', cidr: '', site: 'default', vlanId: '', gateway: '' });
      qc.invalidateQueries({ queryKey: ['subnets'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal membuat subnet', 'error');
    },
  });

  const assignIpMutation = useMutation({
    mutationFn: () => {
      const targetIp = ipForm.ipAddress.trim();
      const existing = subnetDetailQuery.data?.data.ipMap.find((c) => c.ipAddress === targetIp);
      if (existing?.id) {
        return apiFetch(`/api/v1/ip-addresses/${existing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            status: ipForm.status,
            notes: ipForm.notes || null,
          }),
        });
      }
      return apiFetch('/api/v1/ip-addresses', {
        method: 'POST',
        body: JSON.stringify({
          subnetId: activeSubnetId,
          ipAddress: targetIp,
          status: ipForm.status,
          notes: ipForm.notes || null,
        }),
      });
    },
    onSuccess: () => {
      pushToast('Status IP berhasil disimpan', 'success');
      setIpForm({ ipAddress: '', status: 'used', notes: '' });
      qc.invalidateQueries({ queryKey: ['subnets'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal menyimpan status IP', 'error');
    },
  });

  const handleCreateSubnet = (e: FormEvent) => {
    e.preventDefault();
    createSubnetMutation.mutate();
  };

  const handleAssignIp = (e: FormEvent) => {
    e.preventDefault();
    assignIpMutation.mutate();
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold">IPAM & Subnet</h1>
          <p className="text-xs text-slate-400">
            Manajemen subnet per site, validasi IP dalam CIDR, dan peta utilisasi IP.
          </p>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={() => setShowCreateSubnet((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
          >
            <Plus className="h-3.5 w-3.5" /> Tambah Subnet
          </button>
        )}
      </div>

      <Modal
        open={showCreateSubnet && canEdit}
        onClose={() => setShowCreateSubnet(false)}
        title="Tambah Subnet Baru"
        subtitle="Definisikan rentang CIDR jaringan untuk pelacakan alokasi IP."
      >
        <form onSubmit={handleCreateSubnet} className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
          <div>
            <label className="block text-slate-400 mb-1">Nama Subnet *</label>
            <input
              required
              placeholder="Production LAN"
              value={subnetForm.name}
              onChange={(e) => setSubnetForm({ ...subnetForm, name: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">CIDR *</label>
            <input
              required
              placeholder="10.10.1.0/24"
              value={subnetForm.cidr}
              onChange={(e) => setSubnetForm({ ...subnetForm, cidr: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Site</label>
            <input
              placeholder="default"
              value={subnetForm.site}
              onChange={(e) => setSubnetForm({ ...subnetForm, site: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">VLAN ID</label>
            <input
              type="number"
              placeholder="10"
              value={subnetForm.vlanId}
              onChange={(e) => setSubnetForm({ ...subnetForm, vlanId: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 font-mono"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-slate-400 mb-1">Gateway</label>
            <input
              placeholder="10.10.1.1"
              value={subnetForm.gateway}
              onChange={(e) => setSubnetForm({ ...subnetForm, gateway: e.target.value })}
              className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 font-mono"
            />
          </div>
          <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowCreateSubnet(false)}
              className="rounded-lg border border-slate-700 px-4 py-2 text-slate-300 hover:bg-slate-800"
            >
              Batal
            </button>
            <button
              type="submit"
              className="rounded-lg bg-sky-600 px-4 py-2 font-medium text-white hover:bg-sky-500"
            >
              Simpan Subnet
            </button>
          </div>
        </form>
      </Modal>

      {subnetsQuery.isLoading ? (
        <LoadingSkeleton rows={4} />
      ) : subnetsQuery.isError ? (
        <ErrorState onRetry={() => subnetsQuery.refetch()} />
      ) : (subnetsQuery.data?.data ?? []).length === 0 ? (
        <EmptyState
          title="Belum ada subnet"
          description="Buat subnet pertama untuk mulai memetakan alokasi IP."
        />
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <div className="space-y-3">
            {(subnetsQuery.data?.data ?? []).map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSelectedSubnetId(s.id)}
                className={`w-full text-left rounded-xl border p-4 transition-colors ${
                  activeSubnetId === s.id
                    ? 'border-sky-500/50 bg-sky-950/20'
                    : 'border-slate-800 bg-slate-900/60 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold">{s.name}</span>
                  <span className="text-[11px] text-slate-400">{s.site}</span>
                </div>
                <div className="mt-1 font-mono text-xs text-sky-300">{s.cidr}</div>
                <div className="mt-3 flex items-center justify-between text-[11px] text-slate-400">
                  <span>
                    {s.assignedCount} / {s.capacity} IP
                  </span>
                  <span className="font-mono">{s.utilizationPct}%</span>
                </div>
                <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-sky-500"
                    style={{ width: `${Math.min(100, s.utilizationPct)}%` }}
                  />
                </div>
              </button>
            ))}
          </div>

          <div className="lg:col-span-2 rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
            {subnetDetailQuery.isLoading ? (
              <LoadingSkeleton rows={5} />
            ) : subnetDetailQuery.data ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                  <div className="flex items-center gap-2">
                    <Network className="h-4 w-4 text-sky-400" />
                    <span className="font-semibold text-sm">{subnetDetailQuery.data.data.name}</span>
                    <span className="font-mono text-xs text-sky-300">
                      {subnetDetailQuery.data.data.cidr}
                    </span>
                  </div>
                  <div className="flex gap-2 text-xs">
                    <StatusBadge status="used" label="USED" />
                    <StatusBadge status="reserved" label="RESERVED" />
                    <StatusBadge status="available" label="AVAILABLE" />
                  </div>
                </div>

                {canEdit && (
                  <form onSubmit={handleAssignIp} className="grid grid-cols-1 gap-2 sm:grid-cols-4 text-xs">
                    <input
                      required
                      placeholder="IP Address (mis: 10.10.1.10)"
                      value={ipForm.ipAddress}
                      onChange={(e) => setIpForm({ ...ipForm, ipAddress: e.target.value })}
                      className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono"
                    />
                    <select
                      value={ipForm.status}
                      onChange={(e) =>
                        setIpForm({
                          ...ipForm,
                          status: e.target.value as 'used' | 'reserved' | 'available',
                        })
                      }
                      className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
                    >
                      <option value="used">used</option>
                      <option value="reserved">reserved</option>
                      <option value="available">available</option>
                    </select>
                    <input
                      placeholder="Catatan"
                      value={ipForm.notes}
                      onChange={(e) => setIpForm({ ...ipForm, notes: e.target.value })}
                      className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
                    >
                      Alokasikan IP
                    </button>
                  </form>
                )}

                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 md:grid-cols-6 max-h-96 overflow-y-auto pr-1">
                  {subnetDetailQuery.data.data.ipMap.map((cell) => {
                    const cls =
                      cell.status === 'used'
                        ? 'border-sky-500/40 bg-sky-950/30 text-sky-200'
                        : cell.status === 'reserved'
                          ? 'border-amber-500/40 bg-amber-950/30 text-amber-200'
                          : 'border-slate-800 bg-slate-950/50 text-slate-400 hover:border-slate-700';
                    return (
                      <button
                        key={cell.ipAddress}
                        type="button"
                        onClick={() =>
                          setIpForm({
                            ipAddress: cell.ipAddress,
                            status: cell.status,
                            notes: cell.notes ?? '',
                          })
                        }
                        title={cell.notes ?? cell.status}
                        className={`rounded border px-2 py-1.5 text-left font-mono text-[11px] transition-colors ${cls}`}
                      >
                        <div className="truncate">{cell.ipAddress}</div>
                      </button>
                    );
                  })}
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
