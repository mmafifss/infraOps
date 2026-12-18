import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { ZodError } from 'zod';
import { eq, sql, type Database, settings } from '@infraops/db';
import { APP_NAME, type AppEnv } from '@infraops/shared';
import { AppError, sendError } from './lib/errors.js';
import { createSseBroker, registerSseRoutes, type SseBroker } from './lib/sse.js';
import { createAuthMiddleware } from './plugins/auth.js';
import { registerApiTokenRoutes } from './routes/api-tokens.js';
import { registerAlertRoutes } from './routes/alerts.js';
import { registerAssetRoutes } from './routes/assets.js';
import { registerAuditLogRoutes } from './routes/audit-logs.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerBackupRoutes } from './routes/backups.js';
import { registerFirewallRoutes } from './routes/firewall.js';
import { registerGovernanceRoutes } from './routes/governance.js';
import { registerIncidentRoutes } from './routes/incidents.js';
import { registerIpamRoutes } from './routes/ipam.js';
import { registerKnowledgeRoutes } from './routes/knowledge.js';
import { registerLogRoutes } from './routes/logs.js';
import { registerMetricsRoutes } from './routes/metrics.js';
import { registerMonitorRoutes } from './routes/monitors.js';
import { registerOperationsRoutes } from './routes/operations.js';
import { registerOverviewRoutes } from './routes/overview.js';
import { registerPlatformRoutes } from './routes/platform.js';
import { registerReportRoutes } from './routes/reports.js';
import { registerRunbookRoutes } from './routes/runbooks.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerUserRoutes } from './routes/users.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface BuildAppOptions {
  db: Database;
  env: AppEnv;
  sseBroker?: SseBroker;
}

export async function buildApp({ db, env, sseBroker }: BuildAppOptions) {
  const app = Fastify({
    logger: env.NODE_ENV === 'test' ? false : { level: env.LOG_LEVEL },
    bodyLimit: 1024 * 1024, // 1 MB default max body per Section C3
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'"],
      },
    },
  });
  await app.register(cors, {
    origin: env.CORS_ORIGIN
      ? env.CORS_ORIGIN.split(',').map((s) => s.trim())
      : env.NODE_ENV === 'production'
        ? env.APP_BASE_URL
        : true,
    credentials: true,
  });
  await app.register(multipart, {
    limits: {
      fileSize: 5 * 1024 * 1024, // 5 MB max CSV upload
      files: 1,
    },
  });
  await app.register(rateLimit, {
    global: env.NODE_ENV !== 'test',
    max: 300,
    timeWindow: '1 minute',
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: `${APP_NAME} API`,
        description: 'Internal IT Infrastructure Operations, Monitoring, IPAM & Audit API',
        version: '0.1.0',
      },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
          },
        },
      },
    },
    transform: jsonSchemaTransform,
  });

  await app.register(swaggerUi, {
    routePrefix: '/api/docs',
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
      return sendError(reply, error.statusCode, error.code, error.message, error.details);
    }
    if (error instanceof ZodError) {
      return sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'Data input tidak valid',
        error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    }
    const fastifyErr = error as { statusCode?: number; validation?: unknown; message?: string };
    if (fastifyErr.validation) {
      return sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'Validasi request gagal',
        Array.isArray(fastifyErr.validation) ? fastifyErr.validation : [fastifyErr.validation],
      );
    }
    if (fastifyErr.statusCode === 429) {
      return sendError(reply, 429, 'RATE_LIMITED', 'Terlalu banyak permintaan, coba lagi nanti');
    }
    app.log.error(error);
    return sendError(reply, 500, 'INTERNAL_ERROR', 'Terjadi kesalahan internal server');
  });

  app.get('/healthz', async () => {
    return { status: 'ok', app: APP_NAME };
  });

  app.get('/readyz', async (_request, reply) => {
    try {
      await db.execute(sql`SELECT 1`);
      const [hb] = await db
        .select()
        .from(settings)
        .where(eq(settings.key, 'worker_heartbeat_at'))
        .limit(1);
      const hbStr = typeof hb?.value === 'string' ? hb.value : null;
      const workerOk = hbStr ? Date.now() - new Date(hbStr).getTime() < 2 * 60_000 : false;
      return { status: 'ready', db: 'ok', worker: workerOk ? 'ok' : 'unknown' };
    } catch {
      return sendError(reply, 503, 'NOT_READY', 'Database belum siap');
    }
  });

  const auth = createAuthMiddleware(db);
  const broker = sseBroker ?? createSseBroker();

  registerAuthRoutes(app, db, auth, env.NODE_ENV === 'production', env.APP_SECRET_KEY);
  registerUserRoutes(app, db, auth);
  registerSettingsRoutes(app, db, auth);
  registerApiTokenRoutes(app, db, auth);
  registerAuditLogRoutes(app, db, auth);
  registerAssetRoutes(app, db, auth, env.APP_BASE_URL);
  registerIpamRoutes(app, db, auth);
  registerMonitorRoutes(app, db, auth);
  registerAlertRoutes(app, db, auth, env.APP_SECRET_KEY, broker);
  registerKnowledgeRoutes(app, db, auth);
  registerMetricsRoutes(app, db, auth);
  registerBackupRoutes(app, db, auth);
  registerIncidentRoutes(app, db, auth);
  registerRunbookRoutes(app, db, auth);
  registerFirewallRoutes(app, db, auth);
  registerLogRoutes(app, db, auth);
  registerReportRoutes(app, db, auth, env.APP_BASE_URL);
  registerGovernanceRoutes(app, db, auth, env.APP_SECRET_KEY);
  registerOperationsRoutes(app, db, auth);
  registerPlatformRoutes(app, db, auth, env.APP_SECRET_KEY);
  registerOverviewRoutes(app, db, auth);
  registerSseRoutes(app, auth, broker);

  // Serve built SPA in production if apps/web/dist exists
  const webDistDir = path.resolve(__dirname, '../../web/dist');
  if (fs.existsSync(webDistDir)) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: '/',
      wildcard: false,
    });
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api')) {
        return sendError(reply, 404, 'NOT_FOUND', 'Endpoint tidak ditemukan');
      }
      return reply.sendFile('index.html');
    });
  } else {
    app.setNotFoundHandler((_request, reply) => {
      return sendError(reply, 404, 'NOT_FOUND', 'Endpoint tidak ditemukan');
    });
  }

  return { app, broker, auth };
}
