import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  KeyRound,
  Lock,
  Plus,
  Save,
  Settings as SettingsIcon,
  ShieldAlert,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { apiFetch, ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { AlertBanner, ErrorState, LoadingSkeleton, StatusBadge, useToast } from '../components/ui';

interface UserRow {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'operator' | 'viewer';
  isActive: boolean;
  totpEnabled?: boolean;
  require2fa?: boolean;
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
    require2fa: false,
  });
  const [newToken, setNewToken] = useState({
    name: '',
    scope: 'agent',
    assetId: '',
    backupJobId: '',
  });
  const [revealedToken, setRevealedToken] = useState<string | null>(null);

  // Editable settings state
  const [settingsForm, setSettingsForm] = useState({
    timezone: 'Asia/Jakarta',
    retention_days: '30',
    heartbeat_url: '',
    allow_private_targets: true,
  });

  // 2FA state
  const [totpSetup, setTotpSetup] = useState<{
    secret: string;
    otpauthUrl: string;
    recoveryCodes: string[];
  } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [disablePw, setDisablePw] = useState('');

  // Change password state
  const [pwForm, setPwForm] = useState({ currentPassword: '', newPassword: '' });

  // Notification prefs state
  const [notifPrefs, setNotifPrefs] = useState({ telegramChatId: '', emailOverride: '' });

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: () => apiFetch<{ data: Record<string, unknown> }>('/api/v1/settings'),
  });

  useEffect(() => {
    const d = settingsQuery.data?.data;
    if (!d) return;
    setSettingsForm({
      timezone: String(d.timezone ?? 'Asia/Jakarta'),
      retention_days: String(d.retention_days ?? 30),
      heartbeat_url: String(d.heartbeat_url ?? ''),
      allow_private_targets: d.allow_private_targets !== false,
    });
  }, [settingsQuery.data]);

  const prefsQuery = useQuery({
    queryKey: ['me', 'notification-prefs'],
    queryFn: () =>
      apiFetch<{ data: { telegramChatId: string | null; emailOverride: string | null } }>(
        '/api/v1/me/notification-prefs',
      ),
  });

  useEffect(() => {
    const d = prefsQuery.data?.data;
    if (!d) return;
    setNotifPrefs({
      telegramChatId: d.telegramChatId ?? '',
      emailOverride: d.emailOverride ?? '',
    });
  }, [prefsQuery.data]);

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

  const assetsQuery = useQuery({
    queryKey: ['assets', 'token-select'],
    queryFn: () => apiFetch<{ data: Array<{ id: string; hostname: string }> }>('/api/v1/assets?page_size=100'),
    enabled: isAdmin,
  });

  const backupJobsQuery = useQuery({
    queryKey: ['backups', 'jobs-select'],
    queryFn: () => apiFetch<{ data: Array<{ id: string; name: string }> }>('/api/v1/backups/jobs'),
    enabled: isAdmin,
  });

  const saveSettingsMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/settings', {
        method: 'PUT',
        body: JSON.stringify({
          timezone: settingsForm.timezone,
          retention_days: Number(settingsForm.retention_days) || 30,
          heartbeat_url: settingsForm.heartbeat_url,
          allow_private_targets: settingsForm.allow_private_targets,
        }),
      }),
    onSuccess: () => {
      pushToast('Konfigurasi sistem disimpan', 'success');
      qc.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal menyimpan pengaturan', 'error');
    },
  });

  const savePrefsMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/me/notification-prefs', {
        method: 'PUT',
        body: JSON.stringify({
          telegramChatId: notifPrefs.telegramChatId || null,
          emailOverride: notifPrefs.emailOverride || null,
        }),
      }),
    onSuccess: () => pushToast('Preferensi notifikasi disimpan', 'success'),
    onError: (err) =>
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal menyimpan preferensi', 'error'),
  });

  const setup2faMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ data: { secret: string; otpauthUrl: string; recoveryCodes: string[] } }>(
        '/api/v1/auth/2fa/setup',
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      setTotpSetup(res.data);
      pushToast('Scan kode TOTP di Authenticator lalu verifikasi', 'info');
    },
  });

  const verify2faMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/auth/2fa/verify', {
        method: 'POST',
        body: JSON.stringify({ code: totpCode.trim() }),
      }),
    onSuccess: () => {
      setTotpSetup(null);
      setTotpCode('');
      pushToast('2FA TOTP berhasil diaktifkan', 'success');
      qc.invalidateQueries({ queryKey: ['auth', 'me'] });
    },
    onError: (err) =>
      pushToast(err instanceof ApiRequestError ? err.message : 'Kode TOTP tidak valid', 'error'),
  });

  const disable2faMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/auth/2fa/disable', {
        method: 'POST',
        body: JSON.stringify({ password: disablePw }),
      }),
    onSuccess: () => {
      setDisablePw('');
      pushToast('2FA TOTP dinonaktifkan', 'info');
      qc.invalidateQueries({ queryKey: ['auth', 'me'] });
    },
    onError: (err) =>
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal menonaktifkan 2FA', 'error'),
  });

  const changePasswordMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/auth/change-password', {
        method: 'POST',
        body: JSON.stringify(pwForm),
      }),
    onSuccess: () => {
      setPwForm({ currentPassword: '', newPassword: '' });
      pushToast('Password berhasil diperbarui', 'success');
    },
    onError: (err) =>
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal mengganti password', 'error'),
  });

  const createUserMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/v1/users', { method: 'POST', body: JSON.stringify(newUser) }),
    onSuccess: () => {
      pushToast('Pengguna berhasil dibuat', 'success');
      setNewUser({ name: '', email: '', password: '', role: 'operator', require2fa: false });
      qc.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (err) => {
      pushToast(err instanceof ApiRequestError ? err.message : 'Gagal membuat pengguna', 'error');
    },
  });

  const toggleRequire2faMutation = useMutation({
    mutationFn: (vars: { id: string; require2fa: boolean }) =>
      apiFetch(`/api/v1/users/${vars.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ require2fa: vars.require2fa }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['users'] });
      pushToast('Kebijakan 2FA user diperbarui', 'success');
    },
  });

  const createTokenMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ data: { token: string } }>('/api/v1/api-tokens', {
        method: 'POST',
        body: JSON.stringify({
          name: newToken.name,
          scope: newToken.scope,
          ...(newToken.assetId ? { assetId: newToken.assetId } : {}),
          ...(newToken.backupJobId ? { backupJobId: newToken.backupJobId } : {}),
        }),
      }),
    onSuccess: (res) => {
      setRevealedToken(res.data.token);
      setNewToken({ name: '', scope: 'agent', assetId: '', backupJobId: '' });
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
        <h1 className="text-lg font-semibold">Pengaturan Sistem & Akun</h1>
        <p className="text-xs text-slate-400">
          Konfigurasi global, keamanan akun (2FA & password), notifikasi on-call, user, dan API token.
        </p>
      </div>

      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <SettingsIcon className="h-4 w-4 text-sky-400" />
          <span>Konfigurasi Sistem</span>
        </div>
        {settingsQuery.isLoading ? (
          <LoadingSkeleton rows={3} />
        ) : settingsQuery.isError ? (
          <ErrorState onRetry={() => settingsQuery.refetch()} />
        ) : isAdmin ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveSettingsMutation.mutate();
            }}
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs"
          >
            <div>
              <label className="block text-slate-400 mb-1">Timezone</label>
              <input
                value={settingsForm.timezone}
                onChange={(e) => setSettingsForm({ ...settingsForm, timezone: e.target.value })}
                className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Retensi Data (hari)</label>
              <input
                type="number"
                min={1}
                max={365}
                value={settingsForm.retention_days}
                onChange={(e) =>
                  setSettingsForm({ ...settingsForm, retention_days: e.target.value })
                }
                className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Heartbeat URL (Dead-man)</label>
              <input
                value={settingsForm.heartbeat_url}
                onChange={(e) => setSettingsForm({ ...settingsForm, heartbeat_url: e.target.value })}
                placeholder="https://hc-ping.com/..."
                className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              />
            </div>
            <div className="flex flex-col justify-between">
              <label className="inline-flex items-center gap-2 text-slate-300 mt-5">
                <input
                  type="checkbox"
                  checked={settingsForm.allow_private_targets}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, allow_private_targets: e.target.checked })
                  }
                />
                <span>Izinkan Target IP Privat (LAN)</span>
              </label>
              <button
                type="submit"
                disabled={saveSettingsMutation.isPending}
                className="mt-2 inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
              >
                <Save className="h-3.5 w-3.5" /> Simpan Pengaturan
              </button>
            </div>
          </form>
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

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <ShieldCheck className="h-4 w-4 text-sky-400" />
              <span>Keamanan Akun (2FA TOTP)</span>
            </div>
            <StatusBadge
              status={user?.totpEnabled ? 'up' : 'warning'}
              label={user?.totpEnabled ? '2FA AKTIF' : 'BELUM AKTIF'}
            />
          </div>

          {!user?.totpEnabled ? (
            <div className="space-y-3 text-xs">
              {!totpSetup ? (
                <button
                  type="button"
                  onClick={() => setup2faMutation.mutate()}
                  className="rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
                >
                  Aktifkan 2FA TOTP
                </button>
              ) : (
                <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950 p-3">
                  <p className="text-slate-300">
                    Masukkan secret berikut ke Google Authenticator / 1Password:
                  </p>
                  <p className="font-mono text-sky-300 break-all">{totpSetup.secret}</p>
                  <p className="text-[11px] text-slate-400 break-all">{totpSetup.otpauthUrl}</p>
                  <div>
                    <p className="text-slate-400 mb-1">Recovery Codes (simpan di tempat aman):</p>
                    <div className="grid grid-cols-2 gap-1 font-mono text-[11px] text-amber-300">
                      {totpSetup.recoveryCodes.map((c) => (
                        <span key={c}>{c}</span>
                      ))}
                    </div>
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      verify2faMutation.mutate();
                    }}
                    className="flex gap-2 pt-2"
                  >
                    <input
                      required
                      placeholder="Kode 6 digit"
                      value={totpCode}
                      onChange={(e) => setTotpCode(e.target.value)}
                      className="flex-1 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 font-mono"
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-500"
                    >
                      Verifikasi & Aktifkan
                    </button>
                  </form>
                </div>
              )}
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                disable2faMutation.mutate();
              }}
              className="flex gap-2 text-xs"
            >
              <input
                type="password"
                required
                placeholder="Password untuk nonaktifkan 2FA"
                value={disablePw}
                onChange={(e) => setDisablePw(e.target.value)}
                className="flex-1 rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              />
              <button
                type="submit"
                className="rounded-lg border border-rose-500/40 px-3 py-1.5 text-rose-300 hover:bg-rose-500/20"
              >
                Nonaktifkan 2FA
              </button>
            </form>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              changePasswordMutation.mutate();
            }}
            className="border-t border-slate-800 pt-3 space-y-2 text-xs"
          >
            <div className="flex items-center gap-1.5 font-medium text-slate-300">
              <Lock className="h-3.5 w-3.5" /> Ganti Password
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <input
                type="password"
                required
                placeholder="Password saat ini"
                value={pwForm.currentPassword}
                onChange={(e) => setPwForm({ ...pwForm, currentPassword: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              />
              <input
                type="password"
                required
                minLength={8}
                placeholder="Password baru (min 8)"
                value={pwForm.newPassword}
                onChange={(e) => setPwForm({ ...pwForm, newPassword: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              />
              <button
                type="submit"
                className="rounded-lg bg-slate-800 px-3 py-1.5 font-medium text-slate-100 hover:bg-slate-700"
              >
                Perbarui Password
              </button>
            </div>
          </form>
        </section>

        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Bell className="h-4 w-4 text-sky-400" />
            <span>Notifikasi Personal On-Call</span>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              savePrefsMutation.mutate();
            }}
            className="space-y-3 text-xs"
          >
            <div>
              <label className="block text-slate-400 mb-1">Telegram Chat ID Personal</label>
              <input
                value={notifPrefs.telegramChatId}
                onChange={(e) => setNotifPrefs({ ...notifPrefs, telegramChatId: e.target.value })}
                placeholder="mis: 123456789"
                className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Email Override On-Call</label>
              <input
                type="email"
                value={notifPrefs.emailOverride}
                onChange={(e) => setNotifPrefs({ ...notifPrefs, emailOverride: e.target.value })}
                placeholder="oncall@domain.local"
                className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5"
              />
            </div>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500"
            >
              <Save className="h-3.5 w-3.5" /> Simpan Preferensi
            </button>
          </form>
        </section>
      </div>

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

            <form onSubmit={handleCreateUser} className="grid grid-cols-1 gap-2 sm:grid-cols-6">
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
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 px-2">
                <input
                  type="checkbox"
                  checked={newUser.require2fa}
                  onChange={(e) => setNewUser({ ...newUser, require2fa: e.target.checked })}
                />
                Wajib 2FA
              </label>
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
                  <div key={u.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                    <div>
                      <span className="font-medium text-slate-100">{u.name}</span>
                      <span className="ml-2 text-slate-400 font-mono">{u.email}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          toggleRequire2faMutation.mutate({
                            id: u.id,
                            require2fa: !u.require2fa,
                          })
                        }
                        className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
                      >
                        {u.require2fa ? 'Wajib 2FA: ON' : 'Wajib 2FA: OFF'}
                      </button>
                      <StatusBadge status="info" label={u.role} />
                      <StatusBadge
                        status={u.isActive ? 'active' : 'retired'}
                        label={u.isActive ? 'AKTIF' : 'NONAKTIF'}
                      />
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

            <form onSubmit={handleCreateToken} className="grid grid-cols-1 gap-2 sm:grid-cols-4">
              <input
                required
                placeholder="Nama token (mis: prod-api-01 agent)"
                value={newToken.name}
                onChange={(e) => setNewToken({ ...newToken, name: e.target.value })}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs"
              />
              <select
                value={newToken.scope}
                onChange={(e) =>
                  setNewToken({ ...newToken, scope: e.target.value, assetId: '', backupJobId: '' })
                }
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs"
              >
                <option value="agent">agent</option>
                <option value="backup_webhook">backup_webhook</option>
                <option value="log_ingest">log_ingest</option>
                <option value="cron">cron</option>
                <option value="metrics">metrics</option>
                <option value="api">api</option>
              </select>

              {(newToken.scope === 'agent' || newToken.scope === 'log_ingest') && (
                <select
                  required={newToken.scope === 'agent'}
                  value={newToken.assetId}
                  onChange={(e) => setNewToken({ ...newToken, assetId: e.target.value })}
                  className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs"
                >
                  <option value="">-- Pilih Aset --</option>
                  {(assetsQuery.data?.data ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.hostname}
                    </option>
                  ))}
                </select>
              )}

              {newToken.scope === 'backup_webhook' && (
                <select
                  required
                  value={newToken.backupJobId}
                  onChange={(e) => setNewToken({ ...newToken, backupJobId: e.target.value })}
                  className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs"
                >
                  <option value="">-- Pilih Backup Job --</option>
                  {(backupJobsQuery.data?.data ?? []).map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.name}
                    </option>
                  ))}
                </select>
              )}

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
