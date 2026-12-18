import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

function deriveAesKey(secretKey: string): Buffer {
  const decoded = Buffer.from(secretKey, 'base64');
  if (decoded.length === 32 && decoded.toString('base64') === secretKey) {
    return decoded;
  }
  return createHash('sha256').update(secretKey, 'utf8').digest();
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function generateRandomToken(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url');
}

export function encryptSecret(plaintext: string, secretKey: string): Buffer {
  const key = deriveAesKey(secretKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]);
}

export function decryptSecret(payload: Buffer, secretKey: string): string {
  if (payload.length < 28) {
    throw new Error('Invalid encrypted payload');
  }
  const key = deriveAesKey(secretKey);
  const iv = payload.subarray(0, 12);
  const tag = payload.subarray(12, 28);
  const ciphertext = payload.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
