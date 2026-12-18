import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Lock, ShieldCheck } from 'lucide-react';
import { ApiRequestError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { AlertBanner } from '../components/ui';

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [needsTotp, setNeedsTotp] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const trimmed = totpCode.trim();
      const opts = needsTotp
        ? /^\d{6}$/.test(trimmed)
          ? { totpCode: trimmed }
          : { recoveryCode: trimmed }
        : undefined;
      const loggedUser = await login(email, password, opts);
      if (loggedUser?.require2fa && !loggedUser.totpEnabled) {
        navigate('/settings', { replace: true });
      } else {
        navigate('/', { replace: true });
      }
    } catch (err) {
      if (err instanceof ApiRequestError) {
        if (err.code === 'TOTP_REQUIRED') {
          setNeedsTotp(true);
          setError('Masukkan kode 2FA TOTP 6-digit atau recovery code.');
        } else {
          setError(err.message);
        }
      } else {
        setError('Gagal terhubung ke server');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4 text-slate-100">
      <div className="w-full max-w-sm rounded-2xl border border-slate-800 bg-slate-900/70 p-6 shadow-2xl">
        <div className="flex items-center gap-2.5 mb-6">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/15 border border-sky-500/30">
            <ShieldCheck className="h-5 w-5 text-sky-400" />
          </div>
          <div>
            <h1 className="text-base font-semibold">InfraOps Hub</h1>
            <p className="text-xs text-slate-400">Masuk ke panel operasi infrastruktur</p>
          </div>
        </div>

        {error && (
          <div className="mb-4">
            <AlertBanner tone="critical" title="Login gagal" description={error} />
          </div>
        )}

        <form onSubmit={onSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@infraops.local"
              className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">Password</label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </div>
          {needsTotp && (
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Kode 2FA (6 digit) / Recovery Code
              </label>
              <input
                type="text"
                required
                autoFocus
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder="123456"
                className="w-full rounded-lg border border-sky-500/50 bg-slate-950 px-3 py-2 text-sm font-mono text-slate-100 focus:border-sky-500 focus:outline-none"
              />
            </div>
          )}
          <button
            type="submit"
            disabled={submitting}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50 transition-colors"
          >
            <Lock className="h-4 w-4" />
            <span>{submitting ? 'Memproses...' : 'Masuk'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
