const TONE_MAP: Record<string, string> = {
  up: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  active: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  resolved: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  available: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  success: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',

  down: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  firing: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  critical: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  failed: 'bg-rose-500/15 text-rose-300 border-rose-500/30',

  degraded: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  acknowledged: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  maintenance: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  reserved: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  warning: 'bg-amber-500/15 text-amber-300 border-amber-500/30',

  used: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  info: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  spare: 'bg-sky-500/15 text-sky-300 border-sky-500/30',

  unknown: 'bg-slate-500/15 text-slate-300 border-slate-600/40',
  suppressed: 'bg-slate-500/15 text-slate-300 border-slate-600/40',
  retired: 'bg-slate-500/15 text-slate-400 border-slate-700',
};

const DOT_MAP: Record<string, string> = {
  up: 'bg-emerald-400',
  active: 'bg-emerald-400',
  resolved: 'bg-emerald-400',
  down: 'bg-rose-400 animate-pulse',
  firing: 'bg-rose-400 animate-pulse',
  critical: 'bg-rose-400 animate-pulse',
  degraded: 'bg-amber-400',
  acknowledged: 'bg-amber-400',
  warning: 'bg-amber-400',
};

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const key = status.toLowerCase();
  const classes = TONE_MAP[key] ?? TONE_MAP.unknown;
  const dot = DOT_MAP[key];
  const display = (label ?? status).replace(/_/g, ' ').toLowerCase();

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${classes}`}
    >
      {dot && <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />}
      <span className="capitalize">{display}</span>
    </span>
  );
}
