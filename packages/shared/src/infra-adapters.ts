export interface ExternalVM {
  externalId: string;
  name: string;
  status: 'running' | 'stopped';
  node?: string;
  os?: string;
}

export interface IntegrationAdapter {
  listVMs(): Promise<ExternalVM[]>;
}

export class ProxmoxAdapter implements IntegrationAdapter {
  constructor(
    private readonly baseUrl: string,
    private readonly tokenHeader: string, // e.g. PVEAPIToken=user@pam!id=secret
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async listVMs(): Promise<ExternalVM[]> {
    const res = await this.fetchFn(
      `${this.baseUrl.replace(/\/$/, '')}/api2/json/cluster/resources?type=vm`,
      {
        headers: { Authorization: this.tokenHeader },
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!res.ok) {
      throw new Error(`Proxmox API HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      data?: Array<{ vmid: number; name?: string; status?: string; node?: string }>;
    };
    return (json.data ?? []).map((vm) => ({
      externalId: String(vm.vmid),
      name: vm.name ?? `vm-${vm.vmid}`,
      status: vm.status === 'running' ? 'running' : 'stopped',
      node: vm.node,
    }));
  }
}

export class VMwareAdapter implements IntegrationAdapter {
  constructor(
    private readonly baseUrl: string,
    private readonly sessionId: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async listVMs(): Promise<ExternalVM[]> {
    const res = await this.fetchFn(`${this.baseUrl.replace(/\/$/, '')}/api/vcenter/vm`, {
      headers: { 'vmware-api-session-id': this.sessionId },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw new Error(`VMware vCenter API HTTP ${res.status}`);
    }
    const list = (await res.json()) as Array<{
      vm: string;
      name: string;
      power_state: string;
    }>;
    return list.map((vm) => ({
      externalId: vm.vm,
      name: vm.name,
      status: vm.power_state === 'POWERED_ON' ? 'running' : 'stopped',
    }));
  }
}

// D5-9: Normalize network config before hashing & redact secrets for display
export function normalizeNetworkConfig(raw: string): string {
  return raw
    .split(/\r?\n/)
    .filter(
      (line) =>
        !/^\s*!\s*(Last configuration change|NVRAM config last updated|Time:)/i.test(line) &&
        !/^\s*#\s*\w{3}\s+\w{3}\s+\d+/i.test(line) &&
        !/^\s*ntp clock-period\b/i.test(line),
    )
    .join('\n')
    .trim();
}

export function redactConfigSecrets(raw: string): string {
  return raw
    .replace(/(password\s+(?:\d+\s+)?)\S+/gi, '$1****')
    .replace(/(secret\s+(?:\d+\s+)?)\S+/gi, '$1****')
    .replace(/(snmp-server community\s+)\S+/gi, '$1****')
    .replace(/(pre-shared-key\s+)\S+/gi, '$1****');
}
