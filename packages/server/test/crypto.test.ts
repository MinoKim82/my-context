import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig, parseEncryptionKey } from '../src/config.js';
import {
  decryptSecret,
  encryptSecret,
  sha256Hex,
  timingSafeEqualHex,
} from '../src/modules/storage/crypto.js';

describe('storage crypto', () => {
  const validKey = randomBytes(32);

  it('encrypts and decrypts secrets across roundtrips', () => {
    const samples = ['plain-token', '한글 시크릿 토큰 12345', ''];
    for (const plaintext of samples) {
      const encrypted = encryptSecret(plaintext, validKey);
      expect(encrypted).not.toBe(plaintext);
      expect(decryptSecret(encrypted, validKey)).toBe(plaintext);
    }
  });

  it('uses a fresh random IV on every encryption call', () => {
    const first = encryptSecret('same-value', validKey);
    const second = encryptSecret('same-value', validKey);
    expect(first).not.toBe(second);
    expect(first.split(':')[1]).not.toBe(second.split(':')[1]);
  });

  it('enforces exact 32-byte key length', () => {
    const shortKey = randomBytes(16);
    const longKey = randomBytes(64);

    expect(() => encryptSecret('secret', shortKey)).toThrow(/32 bytes/);
    expect(() => encryptSecret('secret', longKey)).toThrow(/32 bytes/);

    const encrypted = encryptSecret('secret', validKey);
    expect(() => decryptSecret(encrypted, shortKey)).toThrow(/32 bytes/);
    expect(() => decryptSecret(encrypted, longKey)).toThrow(/32 bytes/);
  });

  it('detects tampering with ciphertext, auth tag, IV, or wrong key', () => {
    const encrypted = encryptSecret('sensitive-oauth-refresh-token', validKey);
    const [version, ivB64, tagB64, dataB64] = encrypted.split(':') as [
      string,
      string,
      string,
      string,
    ];

    const flipFirstByte = (b64: string): string => {
      const buf = Buffer.from(b64, 'base64');
      buf[0] = (buf[0] ?? 0) ^ 0xff;
      return buf.toString('base64');
    };

    const tamperedCipher = [version, ivB64, tagB64, flipFirstByte(dataB64)].join(':');
    const tamperedTag = [version, ivB64, flipFirstByte(tagB64), dataB64].join(':');
    const tamperedIv = [version, flipFirstByte(ivB64), tagB64, dataB64].join(':');
    const wrongKey = randomBytes(32);

    expect(() => decryptSecret(tamperedCipher, validKey)).toThrow();
    expect(() => decryptSecret(tamperedTag, validKey)).toThrow();
    expect(() => decryptSecret(tamperedIv, validKey)).toThrow();
    expect(() => decryptSecret(encrypted, wrongKey)).toThrow();
  });

  it('hashes with sha256Hex and compares with timingSafeEqualHex', () => {
    const hashA = sha256Hex('agent-token-1');
    const hashB = sha256Hex('agent-token-2');

    expect(hashA).toHaveLength(64);
    expect(timingSafeEqualHex(hashA, hashA)).toBe(true);
    expect(timingSafeEqualHex(hashA, hashB)).toBe(false);
    expect(timingSafeEqualHex(hashA, hashA.slice(0, 62))).toBe(false);
    expect(timingSafeEqualHex('zzzz', 'zzzz')).toBe(false);
    expect(timingSafeEqualHex('', '')).toBe(false);
  });

  it('parses 32-byte hex/base64 keys and normalizes ALLOWED_EMAILS in loadConfig', () => {
    const hexKey = validKey.toString('hex');
    const base64Key = validKey.toString('base64');

    expect(parseEncryptionKey(hexKey).equals(validKey)).toBe(true);
    expect(parseEncryptionKey(base64Key).equals(validKey)).toBe(true);
    expect(() => parseEncryptionKey('too-short')).toThrow();

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '4000',
      PUBLIC_BASE_URL: 'https://context.example.com///',
      TOKEN_ENCRYPTION_KEY: hexKey,
      ALLOWED_EMAILS: ' Alice@Example.com , bob@example.com , ',
    });
    expect(cfg.PORT).toBe(4000);
    expect(cfg.PUBLIC_BASE_URL).toBe('https://context.example.com');
    expect(cfg.ALLOWED_EMAILS).toEqual(['alice@example.com', 'bob@example.com']);

    expect(() =>
      loadConfig({
        NODE_ENV: 'test',
        PUBLIC_BASE_URL: 'ftp://context.example.com',
      }),
    ).toThrow(/http or https/);
  });
});
