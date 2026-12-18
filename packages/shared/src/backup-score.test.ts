import { describe, expect, it } from 'vitest';
import { computeBackupHealthScore } from './backup-score.js';

describe('computeBackupHealthScore (Section E)', () => {
  it('returns 100 for healthy, timely, size-normal backup with recent restore test', () => {
    const res = computeBackupHealthScore({
      missed: false,
      latestStatus: 'success',
      fileSizeBytes: 1000,
      durationSeconds: 30,
      minSizeBytes: 500,
      maxSizeBytes: 5000,
      sizeDeviationPct: 50,
      avgLast7SizeBytes: 980,
      avgLast7DurationSeconds: 28,
      hasRecentOkRestoreTest: true,
    });
    expect(res.score).toBe(100);
    expect(res.anomalies).toHaveLength(0);
  });

  it('deducts points for missed, failed, size anomaly, duration, and missing restore test', () => {
    const res = computeBackupHealthScore({
      missed: true,
      latestStatus: 'failed',
      fileSizeBytes: 100,
      durationSeconds: 120,
      minSizeBytes: 500,
      maxSizeBytes: 5000,
      sizeDeviationPct: 50,
      avgLast7SizeBytes: 1000,
      avgLast7DurationSeconds: 30,
      hasRecentOkRestoreTest: false,
    });
    // 100 - 40 - 30 - 20 - 10 - 15 = -15 -> clamped to 0
    expect(res.score).toBe(0);
    expect(res.anomalies.length).toBe(5);
  });
});
