import argon2 from 'argon2';
import { count, type Database, settings, users } from '@infraops/db';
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
}
