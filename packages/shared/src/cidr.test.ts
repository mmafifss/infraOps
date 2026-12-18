import { describe, expect, it } from 'vitest';
import { getCidrHostCapacity, isIpInCidr, isValidCidr, listCidrHosts } from './cidr.js';

describe('CIDR helpers', () => {
  it('validates IPv4 membership in CIDR', () => {
    expect(isValidCidr('10.10.1.0/24')).toBe(true);
    expect(isValidCidr('999.0.0.0/24')).toBe(false);
    expect(isIpInCidr('10.10.1.25', '10.10.1.0/24')).toBe(true);
    expect(isIpInCidr('10.10.2.25', '10.10.1.0/24')).toBe(false);
  });

  it('computes host capacity and lists hosts', () => {
    expect(getCidrHostCapacity('192.168.1.0/24')).toBe(254);
    expect(getCidrHostCapacity('10.0.0.0/30')).toBe(2);
    expect(listCidrHosts('10.0.0.0/30')).toEqual(['10.0.0.1', '10.0.0.2']);
  });
});
