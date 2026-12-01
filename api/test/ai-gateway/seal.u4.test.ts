import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { KeyringError, openKey, parseKeyring, sealKey } from '../../src/ai-gateway/seal.ts';

/** NFR5.1, BR2.2, BR2.3 (security design, Keys at rest): AES-256-GCM bound to its row. */
describe('provider key sealing', () => {
  const k = () => randomBytes(32).toString('base64');
  const plain = 'test-key-not-real-0123456789';
  const ids = () => ({ organisationId: randomUUID(), credentialId: randomUUID() });

  it('opens what it sealed', () => {
    const ring = parseKeyring(`1:${k()}`);
    const at = ids();
    const sealed = sealKey(ring, plain, at);
    expect(sealed.ciphertext.toString('utf8')).not.toContain(plain);
    expect(openKey(ring, sealed, at)).toEqual({ ok: true, key: plain });
  });

  it('uses a fresh nonce for every seal', () => {
    const ring = parseKeyring(`1:${k()}`);
    const at = ids();
    const a = sealKey(ring, plain, at);
    const b = sealKey(ring, plain, at);
    expect(a.nonce).toHaveLength(12);
    expect(a.nonce.equals(b.nonce)).toBe(false);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
  });

  it('refuses to open a seal moved to another organisation or credential', () => {
    const ring = parseKeyring(`1:${k()}`);
    const at = ids();
    const sealed = sealKey(ring, plain, at);
    expect(openKey(ring, sealed, { ...at, organisationId: randomUUID() })).toEqual({
      ok: false,
      reason: 'failed',
    });
    expect(openKey(ring, sealed, { ...at, credentialId: randomUUID() })).toEqual({
      ok: false,
      reason: 'failed',
    });
  });

  it('seals with the highest listed version and opens every listed one', () => {
    const one = k();
    const old = sealKey(parseKeyring(`1:${one}`), plain, {
      organisationId: 'o',
      credentialId: 'c',
    });
    const ring = parseKeyring(`2:${k()},3:${k()},1:${one}`);
    expect(sealKey(ring, plain, { organisationId: 'o', credentialId: 'c' }).keyVersion).toBe(3);
    expect(openKey(ring, old, { organisationId: 'o', credentialId: 'c' })).toEqual({
      ok: true,
      key: plain,
    });
  });

  it('tells an unlisted version from a listed one that fails', () => {
    const at = ids();
    const sealed = sealKey(parseKeyring(`1:${k()}`), plain, at);
    expect(openKey(parseKeyring(`2:${k()}`), sealed, at)).toEqual({
      ok: false,
      reason: 'unlisted',
    });
    // Same version number, different key (a wrong value): listed but fails.
    expect(openKey(parseKeyring(`1:${k()}`), sealed, at)).toEqual({ ok: false, reason: 'failed' });
    // Tampered ciphertext fails too.
    const ring = parseKeyring(`1:${k()}`);
    const good = sealKey(ring, plain, at);
    good.ciphertext[0] = (good.ciphertext[0] ?? 0) ^ 1;
    expect(openKey(ring, good, at)).toEqual({ ok: false, reason: 'failed' });
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['no version', k()],
    ['short key', `1:${randomBytes(16).toString('base64')}`],
    ['version zero', `0:${k()}`],
    ['version not a number', `x:${k()}`],
    ['repeated version', `1:${k()},1:${k()}`],
    ['empty entry', `1:${k()},`],
  ])('refuses a malformed AI_KEY_ENCRYPTION_KEYS (%s) without printing it', (_name, value) => {
    expect(() => parseKeyring(value)).toThrow(KeyringError);
    try {
      parseKeyring(value);
    } catch (e) {
      if (value) expect((e as Error).message).not.toContain(value.split(':')[1] ?? value);
    }
  });
});
