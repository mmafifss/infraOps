import type { ReactNode } from 'react';
import { AlertOctagon, AlertTriangle, Info, X } from 'lucide-react';

type BannerTone = 'critical' | 'warning' | 'info';

const STYLES: Record<BannerTone, string> = {
  critical: 'border-rose-500/40 bg-rose-950/40 text-rose-100',
  warning: 'border-amber-500/40 bg-amber-950/40 text-amber-100',
  info: 'border-sky-500/40 bg-sky-950/40 text-sky-100',
};

export function AlertBanner({
  tone = 'info',
  title,
  description,
  action,
  onDismiss,
}: {
  tone?: BannerTone;
  title: string;
  description?: string;
  action?: ReactNode;
  onDismiss?: () => void;
}) {
  const Icon = tone === 'critical' ? AlertOctagon : tone === 'warning' ? AlertTriangle : Info;
  return (
    <div className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 ${STYLES[tone]}`}>
      <div className="flex items-start gap-3">
        <Icon className="h-5 w-5 shrink-0 mt-0.5" />
        <div>
          <p className="text-sm font-semibold">{title}</p>
          {description && <p className="mt-0.5 text-xs opacity-85">{description}</p>}
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {action}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="rounded p-1 opacity-70 hover:opacity-100 transition-opacity"
            aria-label="Tutup banner"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}
