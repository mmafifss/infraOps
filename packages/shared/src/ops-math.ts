export interface CapacityPoint {
  dayIndex: number;
  valuePct: number;
}

export interface CapacityForecastResult {
  slopePerDay: number;
  rSquared: number;
  projectedFullAt: Date | null;
}

// D5-1: Linear OLS regression for disk/ram/cpu capacity forecasting
export function computeCapacityForecast(
  points: CapacityPoint[],
  now = new Date(),
): CapacityForecastResult {
  const n = points.length;
  if (n < 2) {
    return { slopePerDay: 0, rSquared: 0, projectedFullAt: null };
  }

  let sumX = 0;
  let sumY = 0;
  for (const p of points) {
    sumX += p.dayIndex;
    sumY += p.valuePct;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let ssXX = 0;
  let ssXY = 0;
  let ssYY = 0;
  for (const p of points) {
    const dx = p.dayIndex - meanX;
    const dy = p.valuePct - meanY;
    ssXX += dx * dx;
    ssXY += dx * dy;
    ssYY += dy * dy;
  }

  if (ssXX === 0) {
    return { slopePerDay: 0, rSquared: 0, projectedFullAt: null };
  }

  const slope = ssXY / ssXX;
  const rSquared = ssYY === 0 ? 1 : Math.min(1, Math.max(0, (ssXY * ssXY) / (ssXX * ssYY)));
  const lastVal = points[n - 1]!.valuePct;

  let projectedFullAt: Date | null = null;
  if (n >= 7 && slope > 0.05 && rSquared >= 0.6) {
    const remainingPct = Math.max(0, 100 - lastVal);
    const daysToFull = remainingPct / slope;
    projectedFullAt = new Date(now.getTime() + daysToFull * 86_400_000);
  }

  return {
    slopePerDay: Math.round(slope * 10000) / 10000,
    rSquared: Math.round(rSquared * 10000) / 10000,
    projectedFullAt,
  };
}

// D5-2: Parse human OS string to endoflife.date product & cycle
export function parseOsToEolProduct(os: string | null | undefined): {
  productSlug: string;
  cycle: string;
} | null {
  if (!os) return null;
  const s = os.trim().toLowerCase();
  const ubuntu = s.match(/ubuntu\s+(\d+\.\d+)/);
  if (ubuntu) return { productSlug: 'ubuntu', cycle: ubuntu[1]! };

  const debian = s.match(/debian\s+(?:gnu\/linux\s+)?(\d+)/);
  if (debian) return { productSlug: 'debian', cycle: debian[1]! };

  const rocky = s.match(/rocky(?:\s+linux)?\s+(\d+)/);
  if (rocky) return { productSlug: 'rocky-linux', cycle: rocky[1]! };

  const alma = s.match(/almalinux\s+(\d+)/);
  if (alma) return { productSlug: 'almalinux', cycle: alma[1]! };

  const alpine = s.match(/alpine(?:\s+linux)?\s+(\d+\.\d+)/);
  if (alpine) return { productSlug: 'alpine', cycle: alpine[1]! };

  const winServer = s.match(/windows\s+server\s+(\d{4})/);
  if (winServer) return { productSlug: 'windows-server', cycle: winServer[1]! };

  return null;
}

// D5-6: Pure service status calculator
export type ComponentState = 'up' | 'down' | 'degraded' | 'unknown';
export type ServiceState = 'operational' | 'degraded' | 'outage' | 'unknown';

export function computeServiceStateFromComponents(
  components: Array<{ state: ComponentState; criticality: 'hard' | 'soft' }>,
): ServiceState {
  if (components.length === 0) return 'unknown';
  if (components.every((c) => c.state === 'unknown')) return 'unknown';

  const hasHardDown = components.some((c) => c.criticality === 'hard' && c.state === 'down');
  if (hasHardDown) return 'outage';

  const hasSoftDownOrHardDegraded = components.some(
    (c) =>
      (c.criticality === 'soft' && c.state === 'down') ||
      (c.criticality === 'hard' && c.state === 'degraded') ||
      (c.criticality === 'soft' && c.state === 'degraded'),
  );
  if (hasSoftDownOrHardDegraded) return 'degraded';

  return 'operational';
}

// D5-7: Pure on-call resolver
export interface OncallScheduleInput {
  rotationType: 'daily' | 'weekly';
  handoffTime: string; // HH:MM
  timezone: string;
  participants: Array<{ userId: string; position: number }>;
  overrides: Array<{ userId: string; startsAt: Date; endsAt: Date }>;
}

export function whoIsOnCall(schedule: OncallScheduleInput, at = new Date()): string | null {
  const activeOverride = schedule.overrides.find(
    (o) => at >= o.startsAt && at <= o.endsAt,
  );
  if (activeOverride) return activeOverride.userId;

  const sorted = [...schedule.participants].sort((a, b) => a.position - b.position);
  if (sorted.length === 0) return null;

  // Convert `at` to local date parts in schedule.timezone using Intl.DateTimeFormat
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: schedule.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const localMidnightUtc = Date.UTC(get('year'), get('month') - 1, get('day'));
  const [hh, mm] = schedule.handoffTime.split(':').map(Number);
  const currentMins = get('hour') * 60 + get('minute');
  const handoffMins = (hh ?? 9) * 60 + (mm ?? 0);

  let dayIndex = Math.floor(localMidnightUtc / 86_400_000);
  if (currentMins < handoffMins) {
    dayIndex -= 1;
  }

  const periodIndex =
    schedule.rotationType === 'daily' ? dayIndex : Math.floor(dayIndex / 7);
  const idx = ((periodIndex % sorted.length) + sorted.length) % sorted.length;
  return sorted[idx]?.userId ?? null;
}
