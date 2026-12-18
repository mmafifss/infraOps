import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, desc, eq, inArray, sql, type Database } from '@infraops/db';
import {
  alerts,
  assets,
  backupJobs,
  backupRuns,
  capacityForecasts,
  configSnapshots,
  discoveredHosts,
  discoveryScans,
  escalationPolicies,
  escalationSteps,
  incidents,
  integrations,
  ipAddresses,
  monitors,
  networkDevices,
  oncallOverrides,
  oncallParticipants,
  oncallSchedules,
  serviceComponents,
  serviceDependencies,
  services,
  statusUpdates,
} from '@infraops/db';
import {
  computeServiceStateFromComponents,
  decryptSecret,
  encryptSecret,
  ProxmoxAdapter,
  redactConfigSecrets,
  VMwareAdapter,
  whoIsOnCall,
  type ComponentState,
} from '@infraops/shared';
import { audit } from '../lib/audit.js';
import { AppError } from '../lib/errors.js';
import type { createAuthMiddleware } from '../plugins/auth.js';

const CreateServiceSchema = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().max(1000).nullable().optional(),
  tier: z.enum(['tier0', 'tier1', 'tier2', 'tier3']).default('tier2'),
  statusPageVisible: z.boolean().default(false),
});

const AddComponentSchema = z.object({
  assetId: z.string().uuid().nullable().optional(),
  monitorId: z.string().uuid().nullable().optional(),
  role: z.string().trim().default('app'),
  criticality: z.enum(['hard', 'soft']).default('hard'),
});

const AddDependencySchema = z.object({
  dependsOnServiceId: z.string().uuid(),
});

const CreateOncallScheduleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  timezone: z.string().default('Asia/Jakarta'),
  rotationType: z.enum(['daily', 'weekly']).default('weekly'),
  handoffTime: z.string().regex(/^\d{2}:\d{2}$/).default('09:00'),
  participantUserIds: z.array(z.string().uuid()).default([]),
});

const CreateStatusUpdateSchema = z.object({
  incidentId: z.string().uuid().nullable().optional(),
  serviceId: z.string().uuid().nullable().optional(),
  kind: z.enum(['investigating', 'identified', 'monitoring', 'resolved', 'maintenance']),
  message: z.string().trim().min(1).max(2000),
});

const CreateNetworkDeviceSchema = z.object({
  assetId: z.string().uuid(),
  vendor: z.enum(['cisco_ios', 'mikrotik', 'juniper', 'linux', 'generic']),
  sshHost: z.string().trim().min(1),
  sshPort: z.number().int().min(1).max(65535).default(22),
  username: z.string().trim().min(1),
  password: z.string().optional(),
  privateKey: z.string().optional(),
});

const CreateIntegrationSchema = z.object({
  type: z.enum(['proxmox', 'vmware']),
  name: z.string().trim().min(1).max(120),
  baseUrl: z.string().url(),
  credential: z.string().min(1),
});

const IdParamSchema = z.object({ id: z.string().uuid() });

async function hasCycle(
  db: Database,
  startServiceId: string,
  targetDepId: string,
): Promise<boolean> {
  if (startServiceId === targetDepId) return true;
  const deps = await db.select().from(serviceDependencies);
  const adj = new Map<string, string[]>();
  for (const d of deps) {
    if (!adj.has(d.serviceId)) adj.set(d.serviceId, []);
    adj.get(d.serviceId)!.push(d.dependsOnServiceId);
  }
  const visited = new Set<string>();
  const stack = [targetDepId];
  while (stack.length > 0) {
    const curr = stack.pop()!;
    if (curr === startServiceId) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    for (const next of adj.get(curr) ?? []) {
      stack.push(next);
    }
  }
  return false;
}

export function registerPlatformRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof createAuthMiddleware>,
  secretKey: string,
) {
  // 5C: Service Catalog & Dependency Map
  app.get(
    '/api/v1/services',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Services'], summary: 'Daftar service catalog beserta komponen & dependensi' },
    },
    async () => {
      const svcRows = await db.select().from(services).orderBy(services.tier, services.name);
      const compRows = await db.select().from(serviceComponents);
      const depRows = await db.select().from(serviceDependencies);
      const monRows = await db.select().from(monitors);
      const monMap = new Map(monRows.map((m) => [m.id, m]));

      const computed = svcRows.map((s) => {
        const comps = compRows.filter((c) => c.serviceId === s.id);
        const states = comps.map((c) => {
          const m = c.monitorId ? monMap.get(c.monitorId) : undefined;
          const state: ComponentState = m ? m.currentState : 'up';
          return { state, criticality: c.criticality };
        });
        const liveState = comps.length > 0 ? computeServiceStateFromComponents(states) : s.currentState;
        return {
          ...s,
          currentState: liveState,
          components: comps,
          dependsOn: depRows.filter((d) => d.serviceId === s.id).map((d) => d.dependsOnServiceId),
        };
      });

      return { data: computed };
    },
  );

  app.post(
    '/api/v1/services',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: { tags: ['Services'], summary: 'Buat service baru', body: CreateServiceSchema },
    },
    async (request, reply) => {
      const body = CreateServiceSchema.parse(request.body);
      const [created] = await db
        .insert(services)
        .values({
          name: body.name,
          description: body.description ?? null,
          tier: body.tier,
          statusPageVisible: body.statusPageVisible,
          ownerUserId: request.auth?.user?.id ?? null,
          currentState: 'operational',
        })
        .returning();
      return reply.status(201).send({ data: created });
    },
  );

  app.patch(
    '/api/v1/services/:id',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Services'],
        summary: 'Perbarui status atau metadata service',
        params: IdParamSchema,
        body: z.object({
          name: z.string().trim().min(1).max(160).optional(),
          tier: z.enum(['tier0', 'tier1', 'tier2', 'tier3']).optional(),
          statusPageVisible: z.boolean().optional(),
          currentState: z.enum(['operational', 'degraded', 'outage', 'unknown']).optional(),
        }),
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const body = request.body as {
        name?: string;
        tier?: 'tier0' | 'tier1' | 'tier2' | 'tier3';
        statusPageVisible?: boolean;
        currentState?: 'operational' | 'degraded' | 'outage' | 'unknown';
      };
      const [updated] = await db
        .update(services)
        .set({ ...body, updatedAt: new Date() })
        .where(eq(services.id, id))
        .returning();
      if (!updated) throw new AppError(404, 'NOT_FOUND', 'Service tidak ditemukan');

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'service.update',
        entityType: 'service',
        entityId: id,
        diff: body,
        ip: request.ip,
      });
      return { data: updated };
    },
  );


  app.post(
    '/api/v1/services/:id/components',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Services'],
        summary: 'Tambah komponen ke service',
        params: IdParamSchema,
        body: AddComponentSchema,
      },
    },
    async (request, reply) => {
      const { id } = IdParamSchema.parse(request.params);
      const body = AddComponentSchema.parse(request.body);
      const [created] = await db
        .insert(serviceComponents)
        .values({
          serviceId: id,
          assetId: body.assetId ?? null,
          monitorId: body.monitorId ?? null,
          role: body.role,
          criticality: body.criticality,
        })
        .returning();
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'service.component_add',
        entityType: 'service',
        entityId: id,
        diff: body,
        ip: request.ip,
      });
      return reply.status(201).send({ data: created });
    },
  );



  app.post(
    '/api/v1/services/:id/dependencies',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Services'],
        summary: 'Tambah dependensi antar service (deteksi siklus)',
        params: IdParamSchema,
        body: AddDependencySchema,
      },
    },
    async (request, reply) => {
      const { id } = IdParamSchema.parse(request.params);
      const { dependsOnServiceId } = AddDependencySchema.parse(request.body);
      if (await hasCycle(db, id, dependsOnServiceId)) {
        throw new AppError(400, 'DEPENDENCY_CYCLE', 'Dependensi ditolak karena membentuk siklus');
      }
      await db
        .insert(serviceDependencies)
        .values({ serviceId: id, dependsOnServiceId })
        .onConflictDoNothing();
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'service.dependency_add',
        entityType: 'service',
        entityId: id,
        diff: { dependsOnServiceId },
        ip: request.ip,
      });
      return reply.status(201).send({ ok: true });
    },
  );

  app.delete(
    '/api/v1/services/:id/dependencies/:depId',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Services'],
        summary: 'Hapus dependensi antar service',
      },
    },
    async (request) => {
      const { id, depId } = request.params as { id: string; depId: string };
      await db
        .delete(serviceDependencies)
        .where(
          and(
            eq(serviceDependencies.serviceId, id),
            eq(serviceDependencies.dependsOnServiceId, depId),
          ),
        );
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'service.dependency_remove',
        entityType: 'service',
        entityId: id,
        diff: { dependsOnServiceId: depId },
        ip: request.ip,
      });
      return { ok: true };
    },
  );

  app.get(
    '/api/v1/assets/:id/impact',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Services'],
        summary: 'Impact analysis: daftar service terdampak (langsung + transitif)',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id: assetId } = IdParamSchema.parse(request.params);
      const directComps = await db
        .select()
        .from(serviceComponents)
        .where(eq(serviceComponents.assetId, assetId));
      const allDeps = await db.select().from(serviceDependencies);
      const allSvcs = await db.select().from(services);
      const svcMap = new Map(allSvcs.map((s) => [s.id, s]));

      const impactedIds = new Set(directComps.map((c) => c.serviceId));
      const queue = [...impactedIds];
      while (queue.length > 0) {
        const curr = queue.shift()!;
        for (const dep of allDeps) {
          if (dep.dependsOnServiceId === curr && !impactedIds.has(dep.serviceId)) {
            impactedIds.add(dep.serviceId);
            queue.push(dep.serviceId);
          }
        }
      }

      const impacted = Array.from(impactedIds)
        .map((sid) => svcMap.get(sid))
        .filter(Boolean);
      return { data: impacted };
    },
  );

  // 5D: On-call & Public Status Page
  app.get(
    '/api/v1/oncall/schedules',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['On-call'], summary: 'Daftar jadwal on-call beserta petugas saat ini' },
    },
    async () => {
      const scheds = await db.select().from(oncallSchedules);
      const parts = await db.select().from(oncallParticipants);
      const overrides = await db.select().from(oncallOverrides);
      const now = new Date();

      const data = scheds.map((s) => {
        const sParts = parts.filter((p) => p.scheduleId === s.id);
        const sOverrides = overrides.filter((o) => o.scheduleId === s.id);
        const currentUserId = whoIsOnCall(
          {
            rotationType: s.rotationType,
            handoffTime: s.handoffTime,
            timezone: s.timezone,
            participants: sParts,
            overrides: sOverrides,
          },
          now,
        );
        return { ...s, participants: sParts, currentUserId };
      });
      return { data };
    },
  );

  app.post(
    '/api/v1/oncall/schedules',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: { tags: ['On-call'], summary: 'Buat jadwal on-call', body: CreateOncallScheduleSchema },
    },
    async (request, reply) => {
      const body = CreateOncallScheduleSchema.parse(request.body);
      const [created] = await db
        .insert(oncallSchedules)
        .values({
          name: body.name,
          timezone: body.timezone,
          rotationType: body.rotationType,
          handoffTime: body.handoffTime,
        })
        .returning();

      if (created && body.participantUserIds.length > 0) {
        await db.insert(oncallParticipants).values(
          body.participantUserIds.map((userId, idx) => ({
            scheduleId: created.id,
            userId,
            position: idx,
          })),
        );
      }

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'oncall_schedule.create',
        entityType: 'oncall_schedule',
        entityId: created?.id,
        diff: { name: body.name, rotationType: body.rotationType },
        ip: request.ip,
      });

      return reply.status(201).send({ data: created });
    },
  );



  app.post(
    '/api/v1/oncall/overrides',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['On-call'],
        summary: 'Tambah override jadwal on-call',
        body: z.object({
          scheduleId: z.string().uuid(),
          userId: z.string().uuid(),
          startsAt: z.string().datetime(),
          endsAt: z.string().datetime(),
          reason: z.string().max(300).optional(),
        }),
      },
    },
    async (request, reply) => {
      const body = request.body as {
        scheduleId: string;
        userId: string;
        startsAt: string;
        endsAt: string;
        reason?: string;
      };
      const [created] = await db
        .insert(oncallOverrides)
        .values({
          scheduleId: body.scheduleId,
          userId: body.userId,
          startsAt: new Date(body.startsAt),
          endsAt: new Date(body.endsAt),
          reason: body.reason ?? null,
        })
        .returning();
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'oncall_override.create',
        entityType: 'oncall_override',
        entityId: created?.id,
        diff: body,
        ip: request.ip,
      });
      return reply.status(201).send({ data: created });
    },
  );



  app.delete(
    '/api/v1/oncall/overrides/:id',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: { tags: ['On-call'], summary: 'Hapus override jadwal on-call', params: IdParamSchema },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      await db.delete(oncallOverrides).where(eq(oncallOverrides.id, id));
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'oncall_override.delete',
        entityType: 'oncall_override',
        entityId: id,
        ip: request.ip,
      });
      return { ok: true };
    },
  );

  app.get(
    '/api/v1/escalation-policies',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['On-call'], summary: 'Daftar escalation policies' },
    },
    async () => {
      const pols = await db.select().from(escalationPolicies);
      const steps = await db.select().from(escalationSteps);
        return {
          data: pols.map((p) => ({
            ...p,
            steps: steps.filter((s) => s.policyId === p.id),
          })),
        };
      },
  );

  app.post(
    '/api/v1/escalation-policies',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['On-call'],
        summary: 'Buat escalation policy',
        body: z.object({
          name: z.string().trim().min(1).max(120),
          isDefault: z.boolean().default(false),
          steps: z
            .array(
              z.object({
                stepOrder: z.number().int().min(1),
                delayMinutes: z.number().int().min(1).max(1440),
                targetType: z.enum(['schedule', 'user', 'channel']),
                targetId: z.string().uuid(),
              }),
            )
            .min(1),
        }),
      },
    },
    async (request, reply) => {
      const body = request.body as {
        name: string;
        isDefault: boolean;
        steps: Array<{
          stepOrder: number;
          delayMinutes: number;
          targetType: 'schedule' | 'user' | 'channel';
          targetId: string;
        }>;
      };
      const [created] = await db
        .insert(escalationPolicies)
        .values({ name: body.name, isDefault: body.isDefault })
        .returning();
      if (created) {
        await db.insert(escalationSteps).values(
          body.steps.map((s) => ({
            policyId: created.id,
            stepOrder: s.stepOrder,
            delayMinutes: s.delayMinutes,
            targetType: s.targetType,
            targetId: s.targetId,
          })),
        );
      }
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'escalation_policy.create',
        entityType: 'escalation_policy',
        entityId: created?.id,
        diff: { name: body.name, steps: body.steps.length },
        ip: request.ip,
      });
      return reply.status(201).send({ data: created });
    },
  );



  // PUBLIC Status Page API (NO AUTH, strictly zero hostnames/IPs/internal errors per D5-8)
  app.get(
    '/api/v1/status',
    {
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: { tags: ['Status Page'], summary: 'Status page publik (tanpa login, tanpa data sensitif)' },
    },
    async (_request, reply) => {
      const visibleServices = await db
        .select({
          id: services.id,
          name: services.name,
          tier: services.tier,
          currentState: services.currentState,
        })
        .from(services)
        .where(eq(services.statusPageVisible, true));

      const updates = await db
        .select({
          id: statusUpdates.id,
          serviceId: statusUpdates.serviceId,
          kind: statusUpdates.kind,
          message: statusUpdates.message,
          publishedAt: statusUpdates.publishedAt,
        })
        .from(statusUpdates)
        .orderBy(desc(statusUpdates.publishedAt))
        .limit(20);

      reply.header('X-Robots-Tag', 'noindex');
      reply.header('Cache-Control', 'public, max-age=30');
      return { data: { services: visibleServices, updates } };
    },
  );

  app.post(
    '/api/v1/status-updates',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Status Page'],
        summary: 'Publikasikan pembaruan status ke status page publik',
        body: CreateStatusUpdateSchema,
      },
    },
    async (request, reply) => {
      const body = CreateStatusUpdateSchema.parse(request.body);
      const [created] = await db
        .insert(statusUpdates)
        .values({
          incidentId: body.incidentId ?? null,
          serviceId: body.serviceId ?? null,
          kind: body.kind,
          message: body.message,
          publishedBy: request.auth?.user?.id ?? null,
        })
        .returning();
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'status_update.publish',
        entityType: 'status_update',
        entityId: created?.id,
        diff: { kind: body.kind, serviceId: body.serviceId },
        ip: request.ip,
      });
      return reply.status(201).send({ data: created });
    },
  );



  // 5E: Network Config Backup & Discovery
  app.get(
    '/api/v1/network-devices',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Network Config'], summary: 'Daftar perangkat jaringan terkelola' },
    },
    async () => {
      const rows = await db
        .select({
          assetId: networkDevices.assetId,
          hostname: assets.hostname,
          vendor: networkDevices.vendor,
          sshHost: networkDevices.sshHost,
          sshPort: networkDevices.sshPort,
          lastBackupAt: networkDevices.lastBackupAt,
          lastBackupStatus: networkDevices.lastBackupStatus,
        })
        .from(networkDevices)
        .innerJoin(assets, eq(networkDevices.assetId, assets.id));
      return { data: rows };
    },
  );

  app.post(
    '/api/v1/network-devices',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Network Config'],
        summary: 'Daftarkan perangkat jaringan untuk backup konfigurasi SSH',
        body: CreateNetworkDeviceSchema,
      },
    },
    async (request, reply) => {
      const body = CreateNetworkDeviceSchema.parse(request.body);
      const credentialEnc = encryptSecret(
        JSON.stringify({
          username: body.username,
          password: body.password,
          privateKey: body.privateKey,
        }),
        secretKey,
      );
      const [created] = await db
        .insert(networkDevices)
        .values({
          assetId: body.assetId,
          vendor: body.vendor,
          sshHost: body.sshHost,
          sshPort: body.sshPort,
          credentialEnc,
        })
        .returning({
          assetId: networkDevices.assetId,
          vendor: networkDevices.vendor,
          sshHost: networkDevices.sshHost,
          sshPort: networkDevices.sshPort,
        });
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'network_device.create',
        entityType: 'network_device',
        entityId: body.assetId,
        diff: { vendor: body.vendor, sshHost: body.sshHost },
        ip: request.ip,
      });
      return reply.status(201).send({ data: created });
    },
  );



  app.post(
    '/api/v1/network-devices/:id/backup',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Network Config'],
        summary: 'Picu backup konfigurasi SSH perangkat jaringan secara manual',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id: assetId } = IdParamSchema.parse(request.params);
      const [dev] = await db
        .select({ assetId: networkDevices.assetId })
        .from(networkDevices)
        .where(eq(networkDevices.assetId, assetId))
        .limit(1);
      if (!dev) throw new AppError(404, 'NOT_FOUND', 'Network device tidak ditemukan');

      await db.execute(
        sql`SELECT pg_notify('infraops_jobs', ${JSON.stringify({ job: 'network_backup', assetId })})`,
      );
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'network_device.backup_trigger',
        entityType: 'network_device',
        entityId: assetId,
        ip: request.ip,
      });
      return { ok: true, queued: true };
    },
  );

  app.get(
    '/api/v1/network-devices/:id/snapshots',
    {
      preHandler: [auth.authenticate],
      schema: {
        tags: ['Network Config'],
        summary: 'Riwayat snapshot konfigurasi (secret ter-redaksi kecuali admin ?reveal=true)',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id: assetId } = IdParamSchema.parse(request.params);
      const reveal =
        (request.query as { reveal?: string }).reveal === 'true' &&
        request.auth?.user?.role === 'admin';

      if (reveal) {
        await audit(db, {
          actorUserId: request.auth?.user?.id,
          action: 'config_snapshot.reveal_secrets',
          entityType: 'asset',
          entityId: assetId,
          ip: request.ip,
        });
      }

      const rows = await db
        .select()
        .from(configSnapshots)
        .where(eq(configSnapshots.assetId, assetId))
        .orderBy(desc(configSnapshots.capturedAt))
        .limit(30);

      return {
        data: rows.map((r) => ({
          ...r,
          content: reveal ? r.content : redactConfigSecrets(r.content),
        })),
      };
    },
  );

  app.get(
    '/api/v1/discovery/hosts',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Discovery'], summary: 'Daftar host hasil auto-discovery' },
    },
    async () => {
      const rows = await db
        .select()
        .from(discoveredHosts)
        .orderBy(desc(discoveredHosts.lastSeenAt))
        .limit(200);
      return { data: rows };
    },
  );

  app.post(
    '/api/v1/discovery/hosts/:id/action',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Discovery'],
        summary: 'Aksi pada host discovery: register_asset | ignore | mark_known',
        params: IdParamSchema,
        body: z.object({ action: z.enum(['register_asset', 'ignore', 'mark_known']) }),
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const { action } = request.body as { action: 'register_asset' | 'ignore' | 'mark_known' };
      const [host] = await db
        .select()
        .from(discoveredHosts)
        .where(eq(discoveredHosts.id, id))
        .limit(1);
      if (!host) throw new AppError(404, 'NOT_FOUND', 'Discovered host tidak ditemukan');

      if (action === 'ignore') {
        await db.update(discoveredHosts).set({ state: 'ignored' }).where(eq(discoveredHosts.id, id));
        await audit(db, {
          actorUserId: request.auth?.user?.id,
          action: 'discovery_host.ignore',
          entityType: 'discovered_host',
          entityId: id,
          ip: request.ip,
        });
        return { ok: true };
      }
      if (action === 'mark_known') {
        await db.update(discoveredHosts).set({ state: 'known' }).where(eq(discoveredHosts.id, id));
        await audit(db, {
          actorUserId: request.auth?.user?.id,
          action: 'discovery_host.mark_known',
          entityType: 'discovered_host',
          entityId: id,
          ip: request.ip,
        });
        return { ok: true };
      }

      // register_asset
      const seqRes = await db.execute(
        sql`SELECT nextval(pg_get_serial_sequence('assets', 'seq_num')) AS seq`,
      );
      const seq = Number((seqRes.rows[0] as { seq?: string | number } | undefined)?.seq ?? 1);
      const assetTag = `IOH-${String(seq).padStart(6, '0')}`;
      const [newAsset] = await db
        .insert(assets)
        .values({
          hostname: host.hostnameRdns ?? `host-${host.ipAddress}`,
          assetTag,
          type: 'server',
          status: 'active',
        })
        .returning();

      if (newAsset) {
        await db
          .insert(ipAddresses)
          .values({
            subnetId: host.subnetId,
            assetId: newAsset.id,
            ipAddress: host.ipAddress,
            status: 'used',
          })
          .onConflictDoNothing();
        await db
          .update(discoveredHosts)
          .set({ state: 'known', matchedAssetId: newAsset.id })
          .where(eq(discoveredHosts.id, id));
      }

      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'discovery_host.register_asset',
        entityType: 'discovered_host',
        entityId: id,
        diff: { assetId: newAsset?.id },
        ip: request.ip,
      });

      return { data: newAsset };
    },
  );

  app.get(
    '/api/v1/discovery/scans',
    {
      preHandler: [auth.authenticate],
      schema: { tags: ['Discovery'], summary: 'Daftar jadwal discovery scan' },
    },
    async () => {
      const rows = await db.select().from(discoveryScans).orderBy(desc(discoveryScans.createdAt));
      return { data: rows };
    },
  );

  app.post(
    '/api/v1/discovery/scans',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Discovery'],
        summary: 'Tambah jadwal discovery scan untuk subnet',
        body: z.object({
          subnetId: z.string().uuid(),
          scanType: z.enum(['ping_sweep', 'tcp_top100']).default('ping_sweep'),
          scheduleCron: z.string().default('0 4 * * *'),
          isActive: z.boolean().default(true),
        }),
      },
    },
    async (request, reply) => {
      const body = request.body as {
        subnetId: string;
        scanType: 'ping_sweep' | 'tcp_top100';
        scheduleCron: string;
        isActive: boolean;
      };
      const [created] = await db.insert(discoveryScans).values(body).returning();
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'discovery_scan.create',
        entityType: 'discovery_scan',
        entityId: created?.id,
        diff: body,
        ip: request.ip,
      });
      return reply.status(201).send({ data: created });
    },
  );



  app.post(
    '/api/v1/discovery/scans/:id/run',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: {
        tags: ['Discovery'],
        summary: 'Picu discovery scan nmap secara manual',
        params: IdParamSchema,
      },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [scan] = await db
        .select()
        .from(discoveryScans)
        .where(eq(discoveryScans.id, id))
        .limit(1);
      if (!scan) throw new AppError(404, 'NOT_FOUND', 'Discovery scan tidak ditemukan');

      await db.execute(
        sql`SELECT pg_notify('infraops_jobs', ${JSON.stringify({ job: 'discovery_scan', scanId: id })})`,
      );
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'discovery_scan.run_trigger',
        entityType: 'discovery_scan',
        entityId: id,
        ip: request.ip,
      });
      return { ok: true, queued: true };
    },
  );

  // 5F: Integrations & Prometheus /metrics
  app.get(
    '/api/v1/integrations',
    {
      preHandler: [auth.requireRole('admin')],
      schema: { tags: ['Integrations'], summary: 'Daftar integrasi Proxmox/VMware (tanpa kredensial)' },
    },
    async () => {
      const rows = await db
        .select({
          id: integrations.id,
          type: integrations.type,
          name: integrations.name,
          baseUrl: integrations.baseUrl,
          syncCron: integrations.syncCron,
          lastSyncedAt: integrations.lastSyncedAt,
          lastStatus: integrations.lastStatus,
        })
        .from(integrations);
      return { data: rows };
    },
  );

  app.post(
    '/api/v1/integrations',
    {
      preHandler: [auth.requireRole('admin')],
      schema: {
        tags: ['Integrations'],
        summary: 'Tambah integrasi Proxmox/VMware (kredensial terenkripsi)',
        body: CreateIntegrationSchema,
      },
    },
    async (request, reply) => {
      const body = CreateIntegrationSchema.parse(request.body);
      const [created] = await db
        .insert(integrations)
        .values({
          type: body.type,
          name: body.name,
          baseUrl: body.baseUrl,
          credentialEnc: encryptSecret(body.credential, secretKey),
        })
        .returning({
          id: integrations.id,
          type: integrations.type,
          name: integrations.name,
          baseUrl: integrations.baseUrl,
        });
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'integration.create',
        entityType: 'integration',
        entityId: created?.id,
        diff: { type: body.type, name: body.name, baseUrl: body.baseUrl },
        ip: request.ip,
      });
      return reply.status(201).send({ data: created });
    },
  );



  app.post(
    '/api/v1/integrations/:id/test',
    {
      preHandler: [auth.requireRole('admin')],
      schema: { tags: ['Integrations'], summary: 'Uji koneksi integrasi Proxmox/VMware', params: IdParamSchema },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [intRow] = await db
        .select()
        .from(integrations)
        .where(eq(integrations.id, id))
        .limit(1);
      if (!intRow) throw new AppError(404, 'NOT_FOUND', 'Integration tidak ditemukan');

      const cred = decryptSecret(intRow.credentialEnc, secretKey);
      const adapter =
        intRow.type === 'proxmox'
          ? new ProxmoxAdapter(intRow.baseUrl, cred)
          : new VMwareAdapter(intRow.baseUrl, cred);
      const vms = await adapter.listVMs();
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'integration.test',
        entityType: 'integration',
        entityId: id,
        diff: { ok: true, vmCount: vms.length },
        ip: request.ip,
      });
      return { ok: true, vmCount: vms.length };
    },
  );

  app.post(
    '/api/v1/integrations/:id/sync',
    {
      preHandler: [auth.requireRole('admin', 'operator')],
      schema: { tags: ['Integrations'], summary: 'Picu sinkronisasi integrasi sekarang', params: IdParamSchema },
    },
    async (request) => {
      const { id } = IdParamSchema.parse(request.params);
      const [intRow] = await db
        .select({ id: integrations.id })
        .from(integrations)
        .where(eq(integrations.id, id))
        .limit(1);
      if (!intRow) throw new AppError(404, 'NOT_FOUND', 'Integration tidak ditemukan');

      await db.execute(
        sql`SELECT pg_notify('infraops_jobs', ${JSON.stringify({ job: 'integration_sync', integrationId: id })})`,
      );
      await audit(db, {
        actorUserId: request.auth?.user?.id,
        action: 'integration.sync_trigger',
        entityType: 'integration',
        entityId: id,
        ip: request.ip,
      });
      return { ok: true, queued: true };
    },
  );

  // D5-12: Prometheus /metrics exposition (Bearer token scope metrics)
  app.get(
    '/metrics',
    {
      preHandler: [auth.requireScope('metrics', 'api')],
      schema: { tags: ['Observability'], summary: 'Prometheus text exposition metrics' },
    },
    async (_request, reply) => {
      const monRows = await db.select().from(monitors);
      const alertRows = await db
        .select()
        .from(alerts)
        .where(inArray(alerts.state, ['firing', 'acknowledged']));
      const incRows = await db
        .select()
        .from(incidents)
        .where(inArray(incidents.status, ['open', 'investigating', 'mitigated']));
      const svcRows = await db.select().from(services);
      const bJobs = await db.select().from(backupJobs).where(eq(backupJobs.isActive, true));
      const capRows = await db.select().from(capacityForecasts);

      const lines: string[] = [
        '# HELP ioh_monitor_up Monitor state (1=up, 0=down)',
        '# TYPE ioh_monitor_up gauge',
      ];

      for (const m of monRows) {
        const upVal = m.currentState === 'up' || m.currentState === 'degraded' ? 1 : 0;
        lines.push(`ioh_monitor_up{monitor="${m.name.replace(/"/g, '\\"')}"} ${upVal}`);
      }

      lines.push('# HELP ioh_alerts_firing Active firing alerts by severity');
      lines.push('# TYPE ioh_alerts_firing gauge');
      for (const sev of ['critical', 'warning', 'info']) {
        const cnt = alertRows.filter((a) => a.severity === sev).length;
        lines.push(`ioh_alerts_firing{severity="${sev}"} ${cnt}`);
      }

      lines.push('# HELP ioh_incident_open_total Total open incidents');
      lines.push('# TYPE ioh_incident_open_total gauge');
      lines.push(`ioh_incident_open_total ${incRows.length}`);

      lines.push('# HELP ioh_backup_jobs_active Active backup jobs count');
      lines.push('# TYPE ioh_backup_jobs_active gauge');
      lines.push(`ioh_backup_jobs_active ${bJobs.length}`);

      lines.push('# HELP ioh_service_status Service operational state (1=operational, 0=degraded/outage)');
      lines.push('# TYPE ioh_service_status gauge');
      for (const s of svcRows) {
        lines.push(`ioh_service_status{service="${s.name.replace(/"/g, '\\"')}"} ${s.currentState === 'operational' ? 1 : 0}`);
      }

      lines.push('# HELP ioh_capacity_days_to_full Projected days until disk mount reaches 100%');
      lines.push('# TYPE ioh_capacity_days_to_full gauge');
      for (const c of capRows) {
        if (c.projectedFullAt) {
          const days = Math.max(0, Math.round((c.projectedFullAt.getTime() - Date.now()) / 86_400_000));
          lines.push(`ioh_capacity_days_to_full{asset_id="${c.assetId}",mount="${c.mount}"} ${days}`);
        }
      }

      // unused import guard for backupRuns/discoveryScans
      void backupRuns;
      void discoveryScans;

      return reply.header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8').send(lines.join('\n') + '\n');
    },
  );
}
