import type { FastifyReply, FastifyRequest } from 'fastify';
import { and, eq, gt, isNull } from '@infraops/db';
import type { Database } from '@infraops/db';
import { apiTokens, sessions, users } from '@infraops/db';
import { sha256Hex } from '@infraops/shared';
import { AppError } from '../lib/errors.js';

export const SESSION_COOKIE_NAME = 'ioh_session';
export const CSRF_HEADER_NAME = 'x-csrf-token';

export type UserRole = 'admin' | 'operator' | 'viewer';
export type ApiTokenScope = 'agent' | 'backup_webhook' | 'log_ingest' | 'api' | 'cron' | 'metrics';

export interface AuthContext {
  type: 'session' | 'token';
  user?: {
    id: string;
    name: string;
    email: string;
    role: UserRole;
  };
  csrfToken?: string;
  token?: {
    id: string;
    name: string;
    scope: ApiTokenScope;
    assetId: string | null;
    backupJobId: string | null;
  };
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function createAuthMiddleware(db: Database) {
  async function authenticate(request: FastifyRequest, _reply: FastifyReply) {
    const authHeader = request.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      const rawToken = authHeader.slice(7).trim();
      if (!rawToken) {
        throw new AppError(401, 'UNAUTHORIZED', 'Token tidak valid');
      }
      const tokenHash = sha256Hex(rawToken);
      const [tokenRow] = await db
        .select()
        .from(apiTokens)
        .where(and(eq(apiTokens.tokenHash, tokenHash), isNull(apiTokens.revokedAt)))
        .limit(1);

      if (!tokenRow) {
        throw new AppError(401, 'UNAUTHORIZED', 'API token tidak valid atau sudah dicabut');
      }

      await db
        .update(apiTokens)
        .set({ lastUsedAt: new Date() })
        .where(eq(apiTokens.id, tokenRow.id));

      request.auth = {
        type: 'token',
        token: {
          id: tokenRow.id,
          name: tokenRow.name,
          scope: tokenRow.scope,
          assetId: tokenRow.assetId,
          backupJobId: tokenRow.backupJobId,
        },
      };
      return;
    }

    const sessionToken = request.cookies?.[SESSION_COOKIE_NAME];
    if (!sessionToken) {
      throw new AppError(401, 'UNAUTHORIZED', 'Sesi tidak ditemukan, silakan login');
    }

    const tokenHash = sha256Hex(sessionToken);
    const now = new Date();
    const rows = await db
      .select({
        sessionId: sessions.id,
        csrfToken: sessions.csrfToken,
        userId: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        isActive: users.isActive,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
      .limit(1);

    const row = rows[0];
    if (!row || !row.isActive) {
      throw new AppError(401, 'UNAUTHORIZED', 'Sesi kedaluwarsa atau akun nonaktif');
    }

    if (MUTATING_METHODS.has(request.method.toUpperCase())) {
      const csrfHeader = request.headers[CSRF_HEADER_NAME];
      if (!csrfHeader || csrfHeader !== row.csrfToken) {
        throw new AppError(403, 'CSRF_INVALID', 'Token CSRF tidak valid');
      }
    }

    request.auth = {
      type: 'session',
      csrfToken: row.csrfToken,
      user: {
        id: row.userId,
        name: row.name,
        email: row.email,
        role: row.role,
      },
    };
  }

  function requireRole(...allowedRoles: UserRole[]) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      await authenticate(request, reply);
      if (request.auth?.type === 'session' && request.auth.user) {
        if (!allowedRoles.includes(request.auth.user.role)) {
          throw new AppError(403, 'FORBIDDEN', 'Anda tidak memiliki izin untuk aksi ini');
        }
        return;
      }
      if (request.auth?.type === 'token' && request.auth.token?.scope === 'api') {
        // API-scoped tokens are admin/automation capable unless restricted
        return;
      }
      throw new AppError(403, 'FORBIDDEN', 'Scope token atau peran tidak diizinkan');
    };
  }

  function requireScope(...allowedScopes: ApiTokenScope[]) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      await authenticate(request, reply);
      if (request.auth?.type !== 'token' || !request.auth.token) {
        throw new AppError(403, 'FORBIDDEN', 'Endpoint ini membutuhkan Bearer API token');
      }
      if (!allowedScopes.includes(request.auth.token.scope)) {
        throw new AppError(403, 'FORBIDDEN', 'Scope API token tidak sesuai');
      }
    };
  }

  return { authenticate, requireRole, requireScope };
}
