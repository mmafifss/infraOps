import type { FastifyInstance } from 'fastify';
import * as OTPAuth from 'otpauth';
import { z } from 'zod';
import { eq } from '@infraops/db';
import type { Database } from '@infraops/db';
import { sessions, users } from '@infraops/db';
import {
  decryptSecret,
  encryptSecret,
  generateRandomToken,
  sha256Hex,
} from '@infraops/shared';
import { verifyPassword } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { AppError } from '../lib/errors.js';
import { SESSION_COOKIE_NAME, type createAuthMiddleware } from '../plugins/auth.js';

const LoginBodySchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  totpCode: z.string().trim().optional(),
  recoveryCode: z.string().trim().optional(),
});

const TotpVerifySchema = z.object({
  code: z.string().trim().min(6).max(12),
});

const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MINUTES = 15;
const SESSION_TTL_DAYS = 7;

function verifyTotpToken(secretBase32: string, code: string): boolean {
  const totp = new OTPAuth.TOTP({
    issuer: 'InfraOps Hub',
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
  return totp.validate({ token: code, window: 1 }) !== null;
}

export function registerAuthRoutes(
  app: FastifyInstance,
  db: Database,
  authMiddleware: ReturnType<typeof createAuthMiddleware>,
  isProd: boolean,
  secretKey: string,
) {
  app.post(
    '/api/v1/auth/login',
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
        },
      },
      schema: {
        tags: ['Auth'],
        summary: 'Login dengan email, password, dan opsional 2FA TOTP / recovery code',
        body: LoginBodySchema,
      },
    },
    async (request, reply) => {
      const body = LoginBodySchema.parse(request.body);
      const email = body.email.toLowerCase();

      const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
      if (!user || !user.isActive) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Email atau password salah');
      }

      const now = new Date();
      if (user.lockedUntil && user.lockedUntil > now) {
        throw new AppError(
          423,
          'ACCOUNT_LOCKED',
          'Akun terkunci sementara karena terlalu banyak percobaan login gagal. Coba lagi nanti.',
        );
      }

      const valid = await verifyPassword(user.passwordHash, body.password);
      if (!valid) {
        const nextFailed = user.failedLoginCount + 1;
        const lockedUntil =
          nextFailed >= MAX_FAILED_LOGINS
            ? new Date(now.getTime() + LOCKOUT_MINUTES * 60_000)
            : null;

        await db
          .update(users)
          .set({
            failedLoginCount: nextFailed,
            lockedUntil,
            updatedAt: now,
          })
          .where(eq(users.id, user.id));

        await audit(db, {
          actorUserId: user.id,
          action: 'auth.login_failed',
          entityType: 'user',
          entityId: user.id,
          diff: { failedLoginCount: nextFailed, locked: lockedUntil !== null },
          ip: request.ip,
        });

        if (lockedUntil) {
          throw new AppError(
            423,
            'ACCOUNT_LOCKED',
            `Akun terkunci ${LOCKOUT_MINUTES} menit setelah ${MAX_FAILED_LOGINS} kali gagal login.`,
          );
        }
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Email atau password salah');
      }

      if (user.totpEnabled && user.totpSecretEnc) {
        let totpOk = false;
        if (body.totpCode) {
          const base32 = decryptSecret(Buffer.from(user.totpSecretEnc, 'base64'), secretKey);
          totpOk = verifyTotpToken(base32, body.totpCode);
        } else if (body.recoveryCode) {
          const recHash = sha256Hex(body.recoveryCode);
          if (user.totpRecoveryHashes.includes(recHash)) {
            totpOk = true;
            const remaining = user.totpRecoveryHashes.filter((h) => h !== recHash);
            await db
              .update(users)
              .set({ totpRecoveryHashes: remaining })
              .where(eq(users.id, user.id));
          }
        }
        if (!totpOk) {
          throw new AppError(401, 'TOTP_REQUIRED', 'Kode 2FA TOTP tidak valid atau diperlukan');
        }
      }

      const rawSessionToken = generateRandomToken(32);
      const csrfToken = generateRandomToken(24);
      const expiresAt = new Date(now.getTime() + SESSION_TTL_DAYS * 86_400_000);

      await db.insert(sessions).values({
        userId: user.id,
        tokenHash: sha256Hex(rawSessionToken),
        csrfToken,
        expiresAt,
        ip: request.ip,
        userAgent: request.headers['user-agent'] ?? null,
      });

      await db
        .update(users)
        .set({
          failedLoginCount: 0,
          lockedUntil: null,
          lastLoginAt: now,
          updatedAt: now,
        })
        .where(eq(users.id, user.id));

      await audit(db, {
        actorUserId: user.id,
        action: 'auth.login',
        entityType: 'user',
        entityId: user.id,
        ip: request.ip,
      });

      reply.setCookie(SESSION_COOKIE_NAME, rawSessionToken, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isProd,
        path: '/',
        expires: expiresAt,
      });

      return {
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          totpEnabled: user.totpEnabled,
          require2fa: user.require2fa,
        },
        csrfToken,
      };
    },
  );

  app.post(
    '/api/v1/auth/2fa/setup',
    {
      preHandler: [authMiddleware.authenticate],
      schema: {
        tags: ['Auth'],
        summary: 'Inisiasi setup 2FA TOTP & generate 8 recovery codes',
      },
    },
    async (request) => {
      const userId = request.auth?.user?.id;
      const email = request.auth?.user?.email;
      if (!userId || !email) {
        throw new AppError(401, 'UNAUTHORIZED', 'Butuh sesi pengguna');
      }

      const secret = new OTPAuth.Secret({ size: 20 });
      const totp = new OTPAuth.TOTP({
        issuer: 'InfraOps Hub',
        label: email,
        algorithm: 'SHA1',
        digits: 6,
        period: 30,
        secret,
      });

      const recoveryCodes = Array.from({ length: 8 }, () => generateRandomToken(6));
      const recoveryHashes = recoveryCodes.map((c) => sha256Hex(c));
      const encBase64 = encryptSecret(secret.base32, secretKey).toString('base64');

      await db
        .update(users)
        .set({
          totpSecretEnc: encBase64,
          totpRecoveryHashes: recoveryHashes,
          totpEnabled: false,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId));

      return {
        data: {
          secret: secret.base32,
          otpauthUrl: totp.toString(),
          recoveryCodes,
        },
      };
    },
  );

  app.post(
    '/api/v1/auth/2fa/verify',
    {
      preHandler: [authMiddleware.authenticate],
      schema: {
        tags: ['Auth'],
        summary: 'Verifikasi kode TOTP untuk mengaktifkan 2FA',
        body: TotpVerifySchema,
      },
    },
    async (request) => {
      const userId = request.auth?.user?.id;
      if (!userId) throw new AppError(401, 'UNAUTHORIZED', 'Butuh sesi pengguna');

      const { code } = TotpVerifySchema.parse(request.body);
      const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      if (!user?.totpSecretEnc) {
        throw new AppError(400, 'VALIDATION_ERROR', '2FA belum diinisiasi');
      }

      const base32 = decryptSecret(Buffer.from(user.totpSecretEnc, 'base64'), secretKey);
      if (!verifyTotpToken(base32, code)) {
        throw new AppError(400, 'INVALID_TOTP', 'Kode TOTP tidak valid');
      }

      await db
        .update(users)
        .set({ totpEnabled: true, updatedAt: new Date() })
        .where(eq(users.id, userId));

      await audit(db, {
        actorUserId: userId,
        action: 'auth.2fa_enabled',
        entityType: 'user',
        entityId: userId,
        ip: request.ip,
      });

      return { ok: true };
    },
  );

  const Disable2faSchema = z.object({
    password: z.string().min(1),
  });

  app.post(
    '/api/v1/auth/2fa/disable',
    {
      preHandler: [authMiddleware.authenticate],
      schema: {
        tags: ['Auth'],
        summary: 'Nonaktifkan 2FA TOTP pada akun sendiri',
        body: Disable2faSchema,
      },
    },
    async (request) => {
      const userId = request.auth?.user?.id;
      if (!userId) throw new AppError(401, 'UNAUTHORIZED', 'Butuh sesi pengguna');

      const { password } = Disable2faSchema.parse(request.body);
      const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      if (!user) throw new AppError(404, 'NOT_FOUND', 'Pengguna tidak ditemukan');
      if (user.require2fa) {
        throw new AppError(403, 'FORBIDDEN', 'Kebijakan admin mewajibkan 2FA tetap aktif pada akun ini');
      }

      const valid = await verifyPassword(user.passwordHash, password);
      if (!valid) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Password salah');
      }

      await db
        .update(users)
        .set({
          totpEnabled: false,
          totpSecretEnc: null,
          totpRecoveryHashes: [],
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId));

      await audit(db, {
        actorUserId: userId,
        action: 'auth.2fa_disabled',
        entityType: 'user',
        entityId: userId,
        ip: request.ip,
      });

      return { ok: true };
    },
  );

  const ChangePasswordSchema = z.object({
    currentPassword: z.string().min(1),
    newPassword: z.string().min(8).max(128),
  });

  app.post(
    '/api/v1/auth/change-password',
    {
      preHandler: [authMiddleware.authenticate],
      schema: {
        tags: ['Auth'],
        summary: 'Ganti password akun sendiri',
        body: ChangePasswordSchema,
      },
    },
    async (request) => {
      const userId = request.auth?.user?.id;
      if (!userId) throw new AppError(401, 'UNAUTHORIZED', 'Butuh sesi pengguna');

      const { currentPassword, newPassword } = ChangePasswordSchema.parse(request.body);
      const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      if (!user) throw new AppError(404, 'NOT_FOUND', 'Pengguna tidak ditemukan');

      const valid = await verifyPassword(user.passwordHash, currentPassword);
      if (!valid) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Password saat ini salah');
      }

      const { hashPassword } = await import('../lib/auth.js');
      const passwordHash = await hashPassword(newPassword);
      await db
        .update(users)
        .set({ passwordHash, updatedAt: new Date() })
        .where(eq(users.id, userId));

      await audit(db, {
        actorUserId: userId,
        action: 'auth.password_changed',
        entityType: 'user',
        entityId: userId,
        ip: request.ip,
      });

      return { ok: true };
    },
  );

  app.post(
    '/api/v1/auth/logout',
    {
      preHandler: [authMiddleware.authenticate],
      schema: {
        tags: ['Auth'],
        summary: 'Logout dan hapus sesi saat ini',
      },
    },
    async (request, reply) => {
      const sessionToken = request.cookies?.[SESSION_COOKIE_NAME];
      if (sessionToken) {
        await db.delete(sessions).where(eq(sessions.tokenHash, sha256Hex(sessionToken)));
      }
      if (request.auth?.user) {
        await audit(db, {
          actorUserId: request.auth.user.id,
          action: 'auth.logout',
          entityType: 'user',
          entityId: request.auth.user.id,
          ip: request.ip,
        });
      }
      reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
      return { ok: true };
    },
  );

  app.get(
    '/api/v1/auth/me',
    {
      preHandler: [authMiddleware.authenticate],
      schema: {
        tags: ['Auth'],
        summary: 'Informasi user yang sedang login',
      },
    },
    async (request) => {
      return {
        user: request.auth?.user ?? null,
        csrfToken: request.auth?.csrfToken ?? null,
      };
    },
  );
}
