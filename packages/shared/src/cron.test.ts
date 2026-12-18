import { describe, expect, it } from 'vitest';
import { getPreviousCronOccurrence, isValidCronExpression } from './cron.js';

describe('cron helpers', () => {
  it('validates cron expressions and computes previous occurrence in timezone', () => {
    expect(isValidCronExpression('0 2 * * *', 'Asia/Jakarta')).toBe(true);
    expect(isValidCronExpression('not a cron', 'Asia/Jakarta')).toBe(false);

    // 2026-06-15 03:00 Asia/Jakarta = 2026-06-14 20:00 UTC
    // Previous "0 2 * * *" in Asia/Jakarta is 2026-06-15 02:00 WIB = 2026-06-14 19:00 UTC
    const now = new Date('2026-06-14T20:00:00Z');
    const prev = getPreviousCronOccurrence('0 2 * * *', 'Asia/Jakarta', now);
    expect(prev.toISOString()).toBe('2026-06-14T19:00:00.000Z');
  });
});
