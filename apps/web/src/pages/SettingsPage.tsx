import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Plus, Settings as SettingsIcon, ShieldAlert, Users } from 'lucide-react';
import { apiFetch, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { AlertBanner, ErrorState, LoadingSkeleton, StatusBadge, useToast } from '../components/ui';

interface UserRow {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'operator' | 'viewer';
  isActive: boolean;
}

interface TokenRow {
  id: string;
  name: string;
  scope: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

export function SettingsPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const qc = useQueryClient();
  const isAdmin = user?.role === 'admin';

  const [newUser, setNewUser] = useState({
    name: '',
    email: '',
    password: '',
    role: 'operator' as 'admin' | 'operator' | 'viewer',
  });
  const [newToken, setNewToken] = useState({ name: '', scope: 'agent' });
  const [revealedToken, setRevealedToken] = useState<string | null>(null);

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: () => apiFetch<{ data: Record<string, unknown> }>('/api/v1/settings'),
  });

  const usersQuery = useQuery({
    queryKey: ['users'],
    queryFn: () => apiFetch<{ data: UserRow[] }>('/api/v1/users'),
    enabled: isAdmin,
  });

  const tokensQuery = useQuery({
    queryKey: ['api-tokens'],
    queryFn: () => apiFetch<{ data: TokenRow[] }>('/api/v1/api-tokens'),
    enabled: isAdmin,
  });

  const createUserMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/users', { method: 'POST', body: JSON.stringify(newUser) }),
    onSuccess: () => {
      pushToast('Pengguna berhasil dibuat', 'success');
      setNewUser({ name: '', email: '', password: '', role: 'operator' });
      qc.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal membuat pengguna', 'error');
    },
  });

  const createTokenMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ data: { token: string } }>('/api/v1/api-tokens', {
        method: 'POST',
        body: JSON.stringify(newToken),
      }),
    onSuccess: (res) => {
      setRevealedToken(res.data.token);
      setNewToken({ name: '', scope: 'agent' });
      pushToast('API token dibuat. Salin sekarang!', 'success');
      qc.invalidateQueries({ queryKey: ['api-tokens'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal membuat token', 'error');
    },
  });

  const revokeTokenMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/v1/api-tokens/${id}/revoke`, { method: 'POST' }),
    onSuccess: () => {
      pushToast('Token dicabut', 'info');
      qc.invalidateQueries({ queryKey: ['api-tokens'] });
    },
  });

  const handleCreateUser = (e: FormEvent) => {
    e.preventDefault();
    createUserMutation.mutate();
  };

  const handleCreateToken = (e: FormEvent) => {
    e.preventDefault();
    createTokenMutation.mutate();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold">Pengaturan Sistem</h1>
        <p className="text-xs text-slate-400">Konfigurasi global, manajemen user, dan API token.</p>
      </div>

      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-3">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <SettingsIcon className="h-4 w-4 text-sky-400" />
          <span>Konfigurasi Sistem</span>
        </div>
        {settingsQuery.isLoading ? (
          <LoadingSkeleton rows={3} />
        ) : settingsQuery.isError ? (
          <ErrorState onRetry={() => settingsQuery.refetch()} />
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
            {Object.entries(settingsQuery.data?.data ?? {}).map(([k, v]) => (
              <div key={k} className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                <div className="text-slate-400 font-mono">{k}</div>
                <div className="mt-1 font-mono text-slate-100 break-all">{String(v)}</div>
              </div>
            ))}
          </div>
        )}
      </section>

      {!isAdmin && (
        <AlertBanner
          tone="info"
          title="Akses Terbatas"
          description="Manajemen pengguna dan API token hanya tersedia untuk peran admin."
        />
      )}

      {isAdmin && (
        <>
          <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Users className="h-4 w-4 text-sky-400" />
              <span>Manajemen Pengguna</span>
            </div>

            <form onSubmit={handleCreateUser} className="grid grid-cols-1 gap-2 sm:grid-cols-5">
              <input
                required
                placeholder="Nama"
                value={newUser.name}
                onChange={(e) => setNewUser({ ...newUser, name: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs"
              />
              <input
                required
                type="email"
                placeholder="Email"
                value={newUser.email}
                onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs"
              />
              <input
                required
                type="password"
                minLength={8}
                placeholder="Password (min 8)"
                value={newUser.password}
                onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs"
              />
              <select
                value={newUser.role}
                onChange={(e) =>
                  setNewUser({ ...newUser, role: e.target.value as 'admin' | 'operator' | 'viewer' })
                }
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs"
              >
                <option value="operator">operator</option>
                <option value="viewer">viewer</option>
                <option value="admin">admin</option>
              </select>
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
              >
                <Plus className="h-3.5 w-3.5" /> Tambah
              </button>
            </form>

            {usersQuery.isLoading ? (
              <LoadingSkeleton rows={3} />
            ) : (
              <div className="divide-y divide-slate-800 rounded-lg border border-slate-800 text-xs">
                {(usersQuery.data?.data ?? []).map((u) => (
                  <div key={u.id} className="flex items-center justify-between px-4 py-2.5">
                    <div>
                      <span className="font-medium text-slate-100">{u.name}</span>
                      <span className="ml-2 text-slate-400 font-mono">{u.email}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge status="info" label={u.role} />
                      <StatusBadge status={u.isActive ? 'active' : 'retired'} label={u.isActive ? 'AKTIF' : 'NONAKTIF'} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <KeyRound className="h-4 w-4 text-sky-400" />
              <span>API Tokens</span>
            </div>

            {revealedToken && (
              <AlertBanner
                tone="warning"
                title="Salin API Token Sekarang (Hanya Ditampilkan Sekali)"
                description={revealedToken}
                onDismiss={() => setRevealedToken(null)}
              />
            )}

            <form onSubmit={handleCreateToken} className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <input
                required
                placeholder="Nama token (mis: prod-api-01 agent)"
                value={newToken.name}
                onChange={(e) => setNewToken({ ...newToken, name: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs"
              />
              <select
                value={newToken.scope}
                onChange={(e) => setNewToken({ ...newToken, scope: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs"
              >
                <option value="agent">agent</option>
                <option value="backup_webhook">backup_webhook</option>
                <option value="log_ingest">log_ingest</option>
                <option value="api">api</option>
              </select>
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
              >
                <Plus className="h-3.5 w-3.5" /> Buat Token
              </button>
            </form>

            {tokensQuery.isLoading ? (
              <LoadingSkeleton rows={2} />
            ) : (
              <div className="divide-y divide-slate-800 rounded-lg border border-slate-800 text-xs">
                {(tokensQuery.data?.data ?? []).map((t) => (
                  <div key={t.id} className="flex items-center justify-between px-4 py-2.5">
                    <div>
                      <span className="font-medium text-slate-100">{t.name}</span>
                      <span className="ml-2 font-mono text-slate-400">[{t.scope}]</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {t.revokedAt ? (
                        <StatusBadge status="retired" label="REVOKED" />
                      ) : (
                        <button
                          type="button"
                          onClick={() => revokeTokenMutation.mutate(t.id)}
                          className="inline-flex items-center gap-1 rounded border border-rose-500/40 px-2 py-0.5 text-[11px] text-rose-300 hover:bg-rose-500/20"
                        >
                          <ShieldAlert className="h-3 w-3" /> Cabut
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
