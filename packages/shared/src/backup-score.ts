export interface BackupScoreInput {
  missed: boolean;
  latestStatus: 'running' | 'success' | 'failed' | null;
  fileSizeBytes: number | null;
  durationSeconds: number | null;
  minSizeBytes: number | null;
  maxSizeBytes: number | null;
  sizeDeviationPct: number;
  avgLast7SizeBytes: number | null;
  avgLast7DurationSeconds: number | null;
  hasRecentOkRestoreTest: boolean;
}

export interface BackupScoreResult {
  score: number;
  anomalies: string[];
}

export function computeBackupHealthScore(input: BackupScoreInput): BackupScoreResult {
  let score = 100;
  const anomalies: string[] = [];

  if (input.missed || input.latestStatus === null) {
    score -= 40;
    anomalies.push('Backup terlewat / belum ada run');
  }

  if (input.latestStatus === 'failed') {
    score -= 30;
    anomalies.push('Run terakhir gagal');
  }

  const size = input.fileSizeBytes;
  if (size !== null) {
    const outOfMinMax =
      (input.minSizeBytes !== null && size < input.minSizeBytes) ||
      (input.maxSizeBytes !== null && size > input.maxSizeBytes);

    let deviated = false;
    if (input.avgLast7SizeBytes !== null && input.avgLast7SizeBytes > 0) {
      const diffPct =
        (Math.abs(size - input.avgLast7SizeBytes) / input.avgLast7SizeBytes) * 100;
      if (diffPct > input.sizeDeviationPct) {
        deviated = true;
      }
    }

    if (outOfMinMax || deviated) {
      score -= 20;
      anomalies.push('Ukuran backup di luar rentang / menyimpang');
    }
  }

  if (
    input.durationSeconds !== null &&
    input.avgLast7DurationSeconds !== null &&
    input.avgLast7DurationSeconds > 0 &&
    input.durationSeconds > 2 * input.avgLast7DurationSeconds
  ) {
    score -= 10;
    anomalies.push('Durasi backup > 2x rata-rata');
  }

  if (!input.hasRecentOkRestoreTest) {
    score -= 15;
    anomalies.push('Belum ada uji restore OK dalam 90 hari');
  }

  return {
    score: Math.max(0, score),
    anomalies,
  };
}
