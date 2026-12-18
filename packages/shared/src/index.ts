import { z } from 'zod';

export * from './env.js';
export * from './crypto.js';
export * from './cidr.js';
export * from './ssrf.js';
export * from './notifier.js';
export * from './backup-score.js';
export * from './cron.js';
export * from './port-scan.js';
export * from './log-parser.js';
export * from './ops-math.js';
export * from './infra-adapters.js';
export * from './knowledge.js';

export const APP_NAME = 'InfraOps Hub';

export const PaginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(25),
  sort: z.string().optional(),
  q: z.string().trim().max(200).optional(),
});

export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown[];
  };
}

export interface PaginatedResponse<T> {
  data: T[];
  meta: {
    page: number;
    page_size: number;
    total: number;
  };
}
