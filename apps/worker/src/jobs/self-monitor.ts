import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { eq, type Database } from '@infraops/db';
import { settings } from '@infraops/db';

export async function runSelfMonitoringTick(db: Database, now = new Date()): Promise<void> {
  // 1. Update worker heartbeat timestamp in settings
  await db
    .insert(settings)
    .values({ key: 'worker_heartbeat_at', value: now.toISOString(), updatedAt: now })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: now.toISOString(), updatedAt: now },
    });

  // 2. Ping external dead-man's switch heartbeat_url if configured
  const [hb] = await db
    .select()
    .from(settings)
    .where(eq(settings.key, 'heartbeat_url'))
    .limit(1);
  const url = typeof hb?.value === 'string' ? hb.value.trim() : '';
  if (url) {
    await fetch(url, { method: 'GET', signal: AbortSignal.timeout(5000) }).catch(() => undefined);
  }
}

export async function runDatabaseBackup(databaseUrl: string, backupDir = './backups'): Promise<string | null> {
  await fs.mkdir(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outFile = path.join(backupDir, `infraops-${stamp}.sql`);

  const ok = await new Promise<boolean>((resolve) => {
    const child = spawn('pg_dump', ['--dbname', databaseUrl, '--file', outFile], { shell: false });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });

  if (!ok) {
    await fs.unlink(outFile).catch(() => undefined);
    return null;
  }

  // Rotate backups > 14 days
  const cutoff = Date.now() - 14 * 86_400_000;
  const files = await fs.readdir(backupDir);
  for (const f of files) {
    if (!f.startsWith('infraops-') || !f.endsWith('.sql')) continue;
    const full = path.join(backupDir, f);
    const stat = await fs.stat(full);
    if (stat.mtimeMs < cutoff) {
      await fs.unlink(full).catch(() => undefined);
    }
  }

  return outFile;
}
