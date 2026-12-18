import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { diffLines } from 'diff';
import { PhoneCall, Plus, Radar, ServerCog } from 'lucide-react';
import { apiFetch, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { StatusBadge, useToast } from '../components/ui';

export function PlatformOpsPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const qc = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'operator';
  const isAdmin = user?.role === 'admin';

  const [tab, setTab] = useState<'oncall' | 'netcfg' | 'discovery' | 'integrations'>('oncall');
  const [schedName, setSchedName] = useState('');
  const [selectedNetAssetId, setSelectedNetAssetId] = useState<string | null>(null);
  const [intForm, setIntForm] = useState({
    type: 'proxmox' as 'proxmox' | 'vmware',
    name: '',
    baseUrl: '',
    credential: '',
  });
  const [netForm, setNetForm] = useState({
    assetId: '',
    vendor: 'cisco_ios' as 'cisco_ios' | 'mikrotik' | 'juniper' | 'linux' | 'generic',
    sshHost: '',
    sshPort: '22',
    username: '',
    password: '',
  });
  const [scanForm, setScanForm] = useState({
    subnetId: '',
    scanType: 'ping_sweep' as 'ping_sweep' | 'tcp_top100',
  });

  const assetsSelectQuery = useQuery({
    queryKey: ['assets', 'platform-select'],
    queryFn: () => apiFetch<{ data: Array<{ id: string; hostname: string }> }>('/api/v1/assets?page_size=100'),
    enabled: tab === 'netcfg' && canEdit,
  });

  const subnetsSelectQuery = useQuery({
    queryKey: ['subnets', 'platform-select'],
    queryFn: () => apiFetch<{ data: Array<{ id: string; cidr: string; name: string }> }>('/api/v1/subnets'),
    enabled: tab === 'discovery' && canEdit,
  });

  const scansQuery = useQuery({
    queryKey: ['discovery', 'scans'],
    queryFn: () =>
      apiFetch<{ data: Array<{ id: string; subnetId: string; scanType: string; lastRunAt: string | null }> }>(
        '/api/v1/discovery/scans',
      ),
    enabled: tab === 'discovery',
  });

  const escalationQuery = useQuery({
    queryKey: ['escalation-policies'],
    queryFn: () =>
      apiFetch<{ data: Array<{ id: string; name: string; isDefault: boolean; steps: unknown[] }> }>(
        '/api/v1/escalation-policies',
      ),
    enabled: tab === 'oncall',
  });

  const oncallQuery = useQuery({
    queryKey: ['oncall', 'schedules'],
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          name: string;
          rotationType: string;
          timezone: string;
          currentUserId: string | null;
        }>;
      }>('/api/v1/oncall/schedules'),
  });

  const netDevicesQuery = useQuery({
    queryKey: ['network-devices'],
    queryFn: () =>
      apiFetch<{
        data: Array<{ assetId: string; hostname: string; vendor: string; sshHost: string }>;
      }>('/api/v1/network-devices'),
    enabled: tab === 'netcfg',
  });

  const snapshotsQuery = useQuery({
    queryKey: ['network-snapshots', selectedNetAssetId],
    queryFn: () =>
      apiFetch<{
        data: Array<{ id: string; content: string; capturedAt: string; changedFromPrevious: boolean }>;
      }>(`/api/v1/network-devices/${selectedNetAssetId}/snapshots`),
    enabled: selectedNetAssetId !== null,
  });

  const discoveryQuery = useQuery({
    queryKey: ['discovery', 'hosts'],
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          ipAddress: string;
          hostnameRdns: string | null;
          openPorts: number[];
          state: string;
        }>;
      }>('/api/v1/discovery/hosts'),
    enabled: tab === 'discovery',
  });

  const integrationsQuery = useQuery({
    queryKey: ['integrations'],
    queryFn: () =>
      apiFetch<{
        data: Array<{ id: string; type: string; name: string; baseUrl: string; lastStatus: string | null }>;
      }>('/api/v1/integrations'),
    enabled: tab === 'integrations' && isAdmin,
  });

  const createSchedMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/oncall/schedules', {
        method: 'POST',
        body: JSON.stringify({ name: schedName, rotationType: 'weekly' }),
      }),
    onSuccess: () => {
      pushToast('Jadwal on-call dibuat', 'success');
      setSchedName('');
      qc.invalidateQueries({ queryKey: ['oncall', 'schedules'] });
    },
  });

  const hostActionMutation = useMutation({
    mutationFn: (vars: { id: string; action: 'register_asset' | 'ignore' | 'mark_known' }) =>
      apiFetch(`/api/v1/discovery/hosts/${vars.id}/action`, {
        method: 'POST',
        body: JSON.stringify({ action: vars.action }),
      }),
    onSuccess: () => {
      pushToast('Status host discovery diperbarui', 'success');
      qc.invalidateQueries({ queryKey: ['discovery', 'hosts'] });
    },
  });

  const createIntMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/integrations', {
        method: 'POST',
        body: JSON.stringify(intForm),
      }),
    onSuccess: () => {
      pushToast('Integrasi ditambahkan', 'success');
      setIntForm({ type: 'proxmox', name: '', baseUrl: '', credential: '' });
      qc.invalidateQueries({ queryKey: ['integrations'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal menambah integrasi', 'error');
    },
  });

  const createNetDeviceMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/network-devices', {
        method: 'POST',
        body: JSON.stringify({
          assetId: netForm.assetId,
          vendor: netForm.vendor,
          sshHost: netForm.sshHost,
          sshPort: Number(netForm.sshPort) || 22,
          username: netForm.username,
          password: netForm.password,
        }),
      }),
    onSuccess: () => {
      pushToast('Perangkat jaringan ditambahkan', 'success');
      setNetForm({ assetId: '', vendor: 'cisco_ios', sshHost: '', sshPort: '22', username: '', password: '' });
      qc.invalidateQueries({ queryKey: ['network-devices'] });
    },
    onError: (err) => pushToast(err instanceof ApiRequestError ? err.message : 'Gagal', 'error'),
  });

  const triggerNetBackupMutation = useMutation({
    mutationFn: (assetId: string) =>
      apiFetch(`/api/v1/network-devices/${assetId}/backup`, { method: 'POST', body: '{}' }),
    onSuccess: () => pushToast('Backup konfigurasi SSH dijadwalkan ke worker', 'success'),
  });

  const createScanMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/discovery/scans', {
        method: 'POST',
        body: JSON.stringify(scanForm),
      }),
    onSuccess: () => {
      pushToast('Jadwal discovery scan dibuat', 'success');
      qc.invalidateQueries({ queryKey: ['discovery', 'scans'] });
    },
  });

  const runScanMutation = useMutation({
    mutationFn: (scanId: string) =>
      apiFetch(`/api/v1/discovery/scans/${scanId}/run`, { method: 'POST', body: '{}' }),
    onSuccess: () => pushToast('Discovery scan nmap dipicu di worker', 'success'),
  });

  const syncIntMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/v1/integrations/${id}/sync`, { method: 'POST', body: '{}' }),
    onSuccess: () => pushToast('Sinkronisasi integrasi dipicu di worker', 'success'),
  });

  const testIntMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ vmCount: number }>(`/api/v1/integrations/${id}/test`, { method: 'POST', body: '{}' }),
    onSuccess: (res) => pushToast(`Koneksi OK (${res.vmCount} VM ditemukan)`, 'success'),
    onError: (err) => pushToast(err instanceof ApiRequestError ? err.message : 'Test koneksi gagal', 'error'),
  });

  const snaps = snapshotsQuery.data?.data ?? [];
  const diffParts =
    snaps.length >= 2 ? diffLines(snaps[1]!.content, snaps[0]!.content) : [];

  const handleAddSched = (e: FormEvent) => {
    e.preventDefault();
    createSchedMutation.mutate();
  };

  const handleAddInt = (e: FormEvent) => {
    e.preventDefault();
    createIntMutation.mutate();
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold">On-Call, Network Config, Discovery & Integrasi</h1>
        <p className="text-xs text-slate-400">
          Jadwal piket on-call, backup konfigurasi SSH dengan diff, auto-discovery IPAM, dan Proxmox/VMware.
        </p>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-2 text-xs">
        {(
          [
            ['oncall', 'On-Call', PhoneCall],
            ['netcfg', 'Network Config', ServerCog],
            ['discovery', 'Discovery', Radar],
            ['integrations', 'Integrasi VM', Plus],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium ${
              tab === id ? 'bg-sky-500/15 text-sky-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Icon className="h-3.5 w-3.5" /> {label}
          </button>
        ))}
      </div>

      {tab === 'oncall' && (
        <div className="space-y-4 text-xs">
          {canEdit && (
            <form onSubmit={handleAddSched} className="flex gap-2 max-w-md">
              <input
                required
                placeholder="Nama Jadwal On-Call *"
                value={schedName}
                onChange={(e) => setSchedName(e.target.value)}
                className="flex-1 rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              />
              <button
                type="submit"
                className="rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
              >
                Tambah
              </button>
            </form>
          )}
          <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/60">
            {(oncallQuery.data?.data ?? []).map((s) => (
              <div key={s.id} className="flex items-center justify-between px-4 py-2.5">
                <div>
                  <span className="font-medium">{s.name}</span>
                  <span className="ml-2 font-mono text-slate-400">
                    ({s.rotationType} • {s.timezone})
                  </span>
                </div>
                <StatusBadge
                  status={s.currentUserId ? 'up' : 'warning'}
                  label={s.currentUserId ? 'ON-CALL AKTIF' : 'BELUM ADA PETUGAS'}
                />
              </div>
            ))}
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-2">
            <h3 className="font-semibold text-sm">Escalation Policies</h3>
            {(escalationQuery.data?.data ?? []).length === 0 ? (
              <p className="text-slate-400">Belum ada escalation policy.</p>
            ) : (
              escalationQuery.data!.data.map((p) => (
                <div key={p.id} className="flex items-center justify-between border-t border-slate-800 pt-2">
                  <span className="font-medium">{p.name}</span>
                  <span className="font-mono text-slate-400">
                    {p.steps.length} step {p.isDefault ? '(Default)' : ''}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {tab === 'netcfg' && (
        <div className="space-y-4 text-xs">
          {canEdit && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createNetDeviceMutation.mutate();
              }}
              className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 grid grid-cols-1 gap-2 sm:grid-cols-6"
            >
              <select
                required
                value={netForm.assetId}
                onChange={(e) => setNetForm({ ...netForm, assetId: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              >
                <option value="">-- Pilih Aset --</option>
                {(assetsSelectQuery.data?.data ?? []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.hostname}
                  </option>
                ))}
              </select>
              <select
                value={netForm.vendor}
                onChange={(e) => setNetForm({ ...netForm, vendor: e.target.value as typeof netForm.vendor })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              >
                <option value="cisco_ios">cisco_ios</option>
                <option value="mikrotik">mikrotik</option>
                <option value="juniper">juniper</option>
                <option value="linux">linux</option>
                <option value="generic">generic</option>
              </select>
              <input
                required
                placeholder="SSH Host / IP"
                value={netForm.sshHost}
                onChange={(e) => setNetForm({ ...netForm, sshHost: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono"
              />
              <input
                required
                placeholder="SSH User"
                value={netForm.username}
                onChange={(e) => setNetForm({ ...netForm, username: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              />
              <input
                type="password"
                placeholder="SSH Password"
                value={netForm.password}
                onChange={(e) => setNetForm({ ...netForm, password: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              />
              <button
                type="submit"
                className="rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
              >
                Tambah Device
              </button>
            </form>
          )}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="space-y-2">
              {(netDevicesQuery.data?.data ?? []).map((d) => (
                <div
                  key={d.assetId}
                  className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 space-y-2"
                >
                  <button
                    type="button"
                    onClick={() => setSelectedNetAssetId(d.assetId)}
                    className="w-full text-left hover:text-sky-300"
                  >
                    <p className="font-semibold">{d.hostname}</p>
                    <p className="font-mono text-slate-400">
                      {d.vendor} • {d.sshHost}
                    </p>
                  </button>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => triggerNetBackupMutation.mutate(d.assetId)}
                      className="rounded border border-sky-500/40 px-2 py-0.5 text-[11px] text-sky-300 hover:bg-sky-500/20"
                    >
                      Backup Sekarang
                    </button>
                  )}
                </div>
              ))}
            </div>
          <div className="lg:col-span-2 rounded-xl border border-slate-800 bg-slate-950 p-4 font-mono text-[11px]">
            {diffParts.length > 0 ? (
              diffParts.map((part, idx) => (
                <pre
                  key={idx}
                  className={
                    part.added
                      ? 'bg-emerald-950/50 text-emerald-300'
                      : part.removed
                        ? 'bg-rose-950/50 text-rose-300'
                        : 'text-slate-400'
                  }
                >
                  {part.value}
                </pre>
              ))
            ) : (
              <p className="text-slate-400">Pilih perangkat dengan ≥2 snapshot untuk melihat diff.</p>
            )}
          </div>
        </div>
        </div>
      )}

      {tab === 'discovery' && (
        <div className="space-y-4 text-xs">
          {canEdit && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createScanMutation.mutate();
              }}
              className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 flex flex-wrap gap-2"
            >
              <select
                required
                value={scanForm.subnetId}
                onChange={(e) => setScanForm({ ...scanForm, subnetId: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              >
                <option value="">-- Pilih Subnet --</option>
                {(subnetsSelectQuery.data?.data ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.cidr})
                  </option>
                ))}
              </select>
              <select
                value={scanForm.scanType}
                onChange={(e) => setScanForm({ ...scanForm, scanType: e.target.value as 'ping_sweep' | 'tcp_top100' })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              >
                <option value="ping_sweep">ping_sweep</option>
                <option value="tcp_top100">tcp_top100</option>
              </select>
              <button
                type="submit"
                className="rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
              >
                Tambah Scan
              </button>
              {(scansQuery.data?.data ?? []).map((sc) => (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => runScanMutation.mutate(sc.id)}
                  className="rounded-lg border border-sky-500/40 px-3 py-1.5 text-sky-300 hover:bg-sky-500/20"
                >
                  Jalankan Scan ({sc.scanType})
                </button>
              ))}
            </form>
          )}
          <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/60">
          {(discoveryQuery.data?.data ?? []).length === 0 ? (
            <p className="p-4 text-slate-400">Belum ada host hasil discovery.</p>
          ) : (
            discoveryQuery.data!.data.map((h) => (
              <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                <div>
                  <span className="font-mono text-sky-300">{h.ipAddress}</span>
                  {h.hostnameRdns && <span className="ml-2 text-slate-400">{h.hostnameRdns}</span>}
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge status={h.state === 'new' ? 'warning' : 'info'} label={h.state} />
                  {canEdit && h.state === 'new' && (
                    <>
                      <button
                        type="button"
                        onClick={() => hostActionMutation.mutate({ id: h.id, action: 'register_asset' })}
                        className="rounded bg-sky-600 px-2 py-0.5 text-white hover:bg-sky-500"
                      >
                        Daftarkan Aset
                      </button>
                      <button
                        type="button"
                        onClick={() => hostActionMutation.mutate({ id: h.id, action: 'ignore' })}
                        className="rounded border border-slate-700 px-2 py-0.5 hover:bg-slate-800"
                      >
                        Abaikan
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
          </div>
        </div>
      )}

      {tab === 'integrations' && isAdmin && (
        <div className="space-y-4 text-xs">
          <form
            onSubmit={handleAddInt}
            className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 grid grid-cols-1 gap-2 sm:grid-cols-5"
          >
            <select
              value={intForm.type}
              onChange={(e) => setIntForm({ ...intForm, type: e.target.value as 'proxmox' | 'vmware' })}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
            >
              <option value="proxmox">Proxmox VE</option>
              <option value="vmware">VMware vCenter</option>
            </select>
            <input
              required
              placeholder="Nama Integrasi *"
              value={intForm.name}
              onChange={(e) => setIntForm({ ...intForm, name: e.target.value })}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
            />
            <input
              required
              type="url"
              placeholder="https://pve.local:8006"
              value={intForm.baseUrl}
              onChange={(e) => setIntForm({ ...intForm, baseUrl: e.target.value })}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono"
            />
            <input
              required
              type="password"
              placeholder="API Token / Session"
              value={intForm.credential}
              onChange={(e) => setIntForm({ ...intForm, credential: e.target.value })}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono"
            />
            <button
              type="submit"
              className="rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
            >
              Tambah
            </button>
          </form>
          <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/60">
            {(integrationsQuery.data?.data ?? []).map((i) => (
              <div key={i.id} className="flex items-center justify-between px-4 py-2.5">
                <div>
                  <span className="font-medium">{i.name}</span>
                  <span className="ml-2 font-mono text-slate-400">
                    [{i.type}] {i.baseUrl}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {isAdmin && (
                    <>
                      <button
                        type="button"
                        onClick={() => testIntMutation.mutate(i.id)}
                        className="rounded border border-slate-700 px-2 py-0.5 text-[11px] hover:bg-slate-800"
                      >
                        Test
                      </button>
                      <button
                        type="button"
                        onClick={() => syncIntMutation.mutate(i.id)}
                        className="rounded border border-sky-500/40 px-2 py-0.5 text-[11px] text-sky-300 hover:bg-sky-500/20"
                      >
                        Sync Sekarang
                      </button>
                    </>
                  )}
                  <StatusBadge status={i.lastStatus === 'ok' ? 'up' : 'info'} label={i.lastStatus ?? 'idle'} />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
