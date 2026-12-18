import { describe, expect, it } from 'vitest';
import { PaginationQuerySchema } from './index.js';

describe('PaginationQuerySchema', () => {
  it('applies defaults', () => {
    const parsed = PaginationQuerySchema.parse({});
    expect(parsed.page).toBe(1);
    expect(parsed.page_size).toBe(25);
  });

  it('rejects page_size > 100', () => {
    expect(() => PaginationQuerySchema.parse({ page_size: 200 })).toThrow();
  });
});
