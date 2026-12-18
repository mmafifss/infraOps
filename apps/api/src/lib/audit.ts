import type { Database } from '@infraops/db';
import { auditLog } from '@infraops/db';

export interface AuditEntry {
  actorUserId?: string | null;
  actorTokenId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  diff?: Record<string, unknown> | null;
  ip?: string | null;
}

export async function audit(db: Database, entry: AuditEntry): Promise<void> {
  await db.insert(auditLog).values({
    actorUserId: entry.actorUserId ?? null,
    actorTokenId: entry.actorTokenId ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    diff: entry.diff ?? null,
    ip: entry.ip ?? null,
  });
}
