import { and, eq, inArray, isNotNull, type Database } from '@infraops/db';
import { firewallRules } from '@infraops/db';
import { processAlertEvent } from '../engine/alert-engine.js';

export async function runFirewallReviewJob(
  db: Database,
  secretKey: string,
  now = new Date(),
): Promise<{ reviewDueCount: number; expiredCount: number }> {
  const rules = await db
    .select()
    .from(firewallRules)
    .where(
      and(
        inArray(firewallRules.status, ['active', 'review_due']),
        isNotNull(firewallRules.reviewDueDate),
      ),
    );

  let reviewDueCount = 0;
  let expiredCount = 0;

  for (const rule of rules) {
    if (!rule.reviewDueDate) continue;
    const diffDays = Math.ceil((rule.reviewDueDate.getTime() - now.getTime()) / 86_400_000);

    if (diffDays <= 0) {
      if (rule.status !== 'expired') {
        await db
          .update(firewallRules)
          .set({ status: 'expired', updatedAt: now })
          .where(eq(firewallRules.id, rule.id));
      }
      expiredCount++;
      await processAlertEvent(
        db,
        secretKey,
        {
          source: 'firewall_review',
          sourceRefId: `fw_review:${rule.id}`,
          assetId: rule.assetId,
          severity: 'critical',
          title: `Firewall rule kedaluwarsa: ${rule.serviceName} (${rule.protocol}/${rule.portStart})`,
          detail: { reviewDueDate: rule.reviewDueDate.toISOString(), diffDays },
          isProblem: true,
        },
        now,
      );
    } else if (diffDays <= 14) {
      if (rule.status !== 'review_due') {
        await db
          .update(firewallRules)
          .set({ status: 'review_due', updatedAt: now })
          .where(eq(firewallRules.id, rule.id));
      }
      reviewDueCount++;
      if (diffDays <= 1 || diffDays <= 7 || diffDays <= 14) {
        await processAlertEvent(
          db,
          secretKey,
          {
            source: 'firewall_review',
            sourceRefId: `fw_review:${rule.id}`,
            assetId: rule.assetId,
            severity: diffDays <= 1 ? 'critical' : 'warning',
            title: `Firewall rule perlu review (H-${diffDays}): ${rule.serviceName}`,
            detail: { reviewDueDate: rule.reviewDueDate.toISOString(), diffDays },
            isProblem: true,
          },
          now,
        );
      }
    }
  }

  return { reviewDueCount, expiredCount };
}
