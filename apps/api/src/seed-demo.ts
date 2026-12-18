import { count, createDb } from '@infraops/db';
import {
  assets,
  backupJobs,
  backupRuns,
  firewallRules,
  ipAddresses,
  licenses,
  monitors,
  runbooks,
  subnets,
} from '@infraops/db';
import { parseEnv } from '@infraops/shared';
import { seedInitialAdminAndSettings } from './lib/auth.js';

async function main() {
  const env = parseEnv();
  const { db, pool } = createDb(env.DATABASE_URL);
  try {
    await seedInitialAdminAndSettings(db, env);
    const [existing] = await db.select({ value: count() }).from(assets);
    if ((existing?.value ?? 0) > 0) {
      console.log('Demo data already present, skipping.');
      return;
    }

    const [srv1, srv2] = await db
      .insert(assets)
      .values([
        {
          hostname: 'prod-api-01',
          assetTag: 'IOH-000001',
          type: 'server',
          os: 'Ubuntu 24.04 LTS',
          location: 'DC-JKT Rack A1',
          vendor: 'Dell PowerEdge',
          status: 'active',
        },
        {
          hostname: 'prod-db-01',
          assetTag: 'IOH-000002',
          type: 'server',
          os: 'Debian 12',
          location: 'DC-JKT Rack A2',
          vendor: 'HPE ProLiant',
          status: 'active',
        },
      ])
      .returning();

    const [subnet] = await db
      .insert(subnets)
      .values({
        name: 'Production LAN',
        cidr: '10.10.1.0/24',
        vlanId: 100,
        site: 'DC-JKT',
        gateway: '10.10.1.1',
      })
      .returning();

    if (subnet && srv1 && srv2) {
      await db.insert(ipAddresses).values([
        { subnetId: subnet.id, assetId: srv1.id, ipAddress: '10.10.1.10', status: 'used', notes: 'API node' },
        { subnetId: subnet.id, assetId: srv2.id, ipAddress: '10.10.1.20', status: 'used', notes: 'Postgres primary' },
      ]);
    }

    if (srv1 && srv2) {
      await db.insert(monitors).values([
        {
          assetId: srv1.id,
          name: 'API Gateway HTTPS',
          type: 'http',
          target: 'https://example.com',
          intervalSeconds: 60,
          currentState: 'up',
        },
        {
          assetId: srv2.id,
          name: 'Postgres TCP 5432',
          type: 'tcp',
          target: '10.10.1.20',
          port: 5432,
          intervalSeconds: 60,
          currentState: 'up',
        },
      ]);

      const [job] = await db
        .insert(backupJobs)
        .values({
          assetId: srv2.id,
          jobName: 'pg-prod-nightly',
          expectedScheduleCron: '0 2 * * *',
          timezone: 'Asia/Jakarta',
          graceMinutes: 60,
        })
        .returning();

      if (job) {
        await db.insert(backupRuns).values({
          jobId: job.id,
          status: 'success',
          fileSizeBytes: 512 * 1024 * 1024,
          durationSeconds: 45,
        });
      }

      await db.insert(runbooks).values({
        assetId: srv2.id,
        category: 'database',
        title: 'PostgreSQL Failover Procedure',
        contentMarkdown: '## Steps\n1. Verify replication lag\n2. Promote standby',
        tags: ['postgres', 'ha'],
      });

      await db.insert(firewallRules).values({
        assetId: srv1.id,
        portStart: 443,
        portEnd: 443,
        protocol: 'tcp',
        sourceCidr: '0.0.0.0/0',
        serviceName: 'HTTPS Public',
        justification: 'Public API ingress',
      });

      await db.insert(licenses).values({
        assetId: srv1.id,
        name: 'RedHat Enterprise Linux',
        vendor: 'RedHat',
        seats: 2,
        expiryDate: new Date(Date.now() + 20 * 86_400_000),
      });
    }

    console.log('Demo seed completed.');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
