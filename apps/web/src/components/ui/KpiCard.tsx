import type { ReactNode } from 'react';

type Tone = 'default' | 'success' | 'warning' | 'danger';

const TONE_BORDER: Record<Tone, string> = {
  default: 'border-slate-800',
  success: 'border-emerald-500/30',
  warning: 'border-amber-500/30',
  danger: 'border-rose-500/40',
};

export function KpiCard({
  title,
  value,
  subtitle,
  icon,
  tone = 'default',
  loading = false,
}: {
  title: string;
  value: string | number;
  subtitle?: string;
  icon?: ReactNode;
  tone?: Tone;
  loading?: boolean;
}) {
  return (
    <div className={`rounded-xl border bg-slate-900/70 p-4 ${TONE_BORDER[tone]}`}>
      <div className="flex items-center justify-between text-xs font-medium text-slate-400">
        <span>{title}</span>
        {icon && <span className="text-slate-400">{icon}</span>}
      </div>
      {loading ? (
        <div className="mt-3 h-7 w-20 animate-pulse rounded bg-slate-800" />
      ) : (
        <div className="mt-2 text-2xl font-semibold tracking-tight text-slate-100 font-mono">
          {value}
        </div>
      )}
      {subtitle && <p className="mt-1 text-xs text-slate-400">{subtitle}</p>}
    </div>
  );
}
