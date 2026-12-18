import { CronExpressionParser } from 'cron-parser';

export function isValidCronExpression(expr: string, timezone = 'Asia/Jakarta'): boolean {
  try {
    CronExpressionParser.parse(expr, { tz: timezone });
    return true;
  } catch {
    return false;
  }
}

export function getPreviousCronOccurrence(
  expr: string,
  timezone = 'Asia/Jakarta',
  now = new Date(),
): Date {
  const interval = CronExpressionParser.parse(expr, {
    currentDate: now,
    tz: timezone,
  });
  return interval.prev().toDate();
}
