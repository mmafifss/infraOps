import { describe, expect, it } from 'vitest';
import {
  computeCapacityForecast,
  computeServiceStateFromComponents,
  parseOsToEolProduct,
  whoIsOnCall,
} from './ops-math.js';

describe('Fase 5 pure logic (OLS, OS parser, Service status, On-call)', () => {
  it('computes accurate OLS capacity forecast for linear growth and returns null for flat/noisy data', () => {
    const now = new Date('2026-06-01T00:00:00Z');
    // Linear: 70% + 2%/day -> day 6 = 82% -> 9 days left to 100%
    const linear = Array.from({ length: 7 }, (_, i) => ({
      dayIndex: i,
      valuePct: 70 + i * 2,
    }));
    const res = computeCapacityForecast(linear, now);
    expect(res.slopePerDay).toBe(2);
    expect(res.rSquared).toBe(1);
    expect(res.projectedFullAt).not.toBeNull();
    const diffDays = (res.projectedFullAt!.getTime() - now.getTime()) / 86_400_000;
    expect(Math.round(diffDays)).toBe(9);

    // Flat -> null
    const flat = Array.from({ length: 7 }, (_, i) => ({ dayIndex: i, valuePct: 50 }));
    expect(computeCapacityForecast(flat, now).projectedFullAt).toBeNull();
  });

  it('parses OS strings to endoflife.date products', () => {
    expect(parseOsToEolProduct('Ubuntu 22.04.4 LTS')).toEqual({
      productSlug: 'ubuntu',
      cycle: '22.04',
    });
    expect(parseOsToEolProduct('Debian 12')).toEqual({ productSlug: 'debian', cycle: '12' });
    expect(parseOsToEolProduct('Custom OS')).toBeNull();
  });

  it('computes service state from hard/soft components', () => {
    expect(
      computeServiceStateFromComponents([
        { state: 'up', criticality: 'hard' },
        { state: 'down', criticality: 'soft' },
      ]),
    ).toBe('degraded');
    expect(
      computeServiceStateFromComponents([
        { state: 'down', criticality: 'hard' },
        { state: 'up', criticality: 'soft' },
      ]),
    ).toBe('outage');
    expect(
      computeServiceStateFromComponents([{ state: 'unknown', criticality: 'hard' }]),
    ).toBe('unknown');
  });

  it('resolves whoIsOnCall with rotation, handoff time, and override priority', () => {
    const sched = {
      rotationType: 'daily' as const,
      handoffTime: '09:00',
      timezone: 'Asia/Jakarta',
      participants: [
        { userId: 'u1', position: 0 },
        { userId: 'u2', position: 1 },
      ],
      overrides: [],
    };
    const beforeHandoff = whoIsOnCall(sched, new Date('2026-06-15T01:00:00Z')); // 08:00 WIB
    const afterHandoff = whoIsOnCall(sched, new Date('2026-06-15T03:00:00Z')); // 10:00 WIB
    expect(beforeHandoff).not.toBe(afterHandoff);

    const withOverride = whoIsOnCall(
      {
        ...sched,
        overrides: [
          {
            userId: 'u3',
            startsAt: new Date('2026-06-15T00:00:00Z'),
            endsAt: new Date('2026-06-15T06:00:00Z'),
          },
        ],
      },
      new Date('2026-06-15T03:00:00Z'),
    );
    expect(withOverride).toBe('u3');
  });
});
