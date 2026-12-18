import { describe, expect, it, vi } from 'vitest';
import {
  normalizeNetworkConfig,
  ProxmoxAdapter,
  redactConfigSecrets,
  VMwareAdapter,
} from './infra-adapters.js';

describe('Fase 5 adapters & config normalization', () => {
  it('fetches VMs from ProxmoxAdapter and VMwareAdapter', async () => {
    const pveFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [{ vmid: 101, name: 'web-vm', status: 'running', node: 'pve1' }],
        }),
        { status: 200 },
      ),
    );
    const pve = new ProxmoxAdapter('https://pve.local:8006', 'PVEAPIToken=a!b=c', pveFetch);
    const pveVms = await pve.listVMs();
    expect(pveVms).toEqual([{ externalId: '101', name: 'web-vm', status: 'running', node: 'pve1' }]);

    const vmwFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify([{ vm: 'vm-42', name: 'db-vm', power_state: 'POWERED_OFF' }]),
        { status: 200 },
      ),
    );
    const vmw = new VMwareAdapter('https://vcenter.local', 'sess-123', vmwFetch);
    const vmwVms = await vmw.listVMs();
    expect(vmwVms).toEqual([{ externalId: 'vm-42', name: 'db-vm', status: 'stopped' }]);
  });

  it('normalizes dynamic lines and redacts secrets in network configs', () => {
    const raw = [
      '! Last configuration change at 10:00:00 UTC',
      'ntp clock-period 17179869',
      'username admin secret 5 $1$xyz$secret',
      'snmp-server community publicRO RO',
      'interface GigabitEthernet0/1',
    ].join('\n');

    const norm = normalizeNetworkConfig(raw);
    expect(norm).not.toContain('Last configuration change');
    expect(norm).not.toContain('ntp clock-period');

    const redacted = redactConfigSecrets(norm);
    expect(redacted).not.toContain('$1$xyz$secret');
    expect(redacted).not.toContain('publicRO');
    expect(redacted).toContain('****');
  });
});
