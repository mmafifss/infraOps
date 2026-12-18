import argon2 from 'argon2';
import { count, type Database, logRules, settings, users } from '@infraops/db';
import type { AppEnv } from '@infraops/shared';

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

export async function seedInitialAdminAndSettings(db: Database, env: AppEnv): Promise<void> {
  const [countRow] = await db.select({ value: count() }).from(users);
  if ((countRow?.value ?? 0) === 0) {
    const passwordHash = await hashPassword(env.SEED_ADMIN_PASSWORD);
    await db.insert(users).values({
      name: env.SEED_ADMIN_NAME,
      email: env.SEED_ADMIN_EMAIL.toLowerCase(),
      passwordHash,
      role: 'admin',
      isActive: true,
    });
  }

  const defaultSettings: Array<{ key: string; value: unknown }> = [
    { key: 'timezone', value: env.DEFAULT_TIMEZONE },
    { key: 'retention_days', value: 30 },
    { key: 'failure_threshold_default', value: 3 },
    { key: 'base_url', value: env.APP_BASE_URL },
    { key: 'heartbeat_url', value: '' },
    { key: 'allow_private_targets', value: true },
  ];

  for (const item of defaultSettings) {
    await db
      .insert(settings)
      .values({ key: item.key, value: item.value })
      .onConflictDoNothing({ target: settings.key });
  }

  const [ruleCountRow] = await db.select({ value: count() }).from(logRules);
  if ((ruleCountRow?.value ?? 0) === 0) {
    await db.insert(logRules).values([
      {
        name: 'SSH Brute Force (10 gagal / 5 menit / IP)',
        eventType: 'brute_force',
        windowSeconds: 300,
        threshold: 10,
        groupBy: 'source_ip',
        severity: 'critical',
        isActive: true,
      },
      {
        name: 'HTTP 5xx Spike (>20 / menit / asset)',
        eventType: 'http_5xx',
        windowSeconds: 60,
        threshold: 20,
        groupBy: 'asset',
        severity: 'critical',
        isActive: true,
      },
    ]);
  }
}
