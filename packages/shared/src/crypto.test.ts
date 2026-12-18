import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, generateRandomToken, sha256Hex } from './crypto.js';

describe('crypto helpers', () => {
  const key = Buffer.alloc(32, 7).toString('base64');

  it('encrypts and decrypts secrets with AES-256-GCM', () => {
    const encrypted = encryptSecret('super-secret-bot-token', key);
    expect(encrypted.toString('utf8')).not.toContain('super-secret-bot-token');
    expect(decryptSecret(encrypted, key)).toBe('super-secret-bot-token');
  });

  it('hashes consistently with sha256Hex and generates unique tokens', () => {
    expect(sha256Hex('abc')).toBe(sha256Hex('abc'));
    expect(sha256Hex('abc')).not.toBe(sha256Hex('abcd'));
    expect(generateRandomToken()).not.toBe(generateRandomToken());
  });
});
