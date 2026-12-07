/**
 * U4 provider-key sealing (NFR5.1; security design, Keys at rest), shared by `api` and by the
 * `migrate` image (its key check and `reseal-ai-keys.ts`), which ships `db/src` only.
 * AES-256-GCM, a fresh 12-byte nonce per seal, additional data `<organisationId>:<credentialId>`.
 * `AI_KEY_ENCRYPTION_KEYS` is `<version>:<base64 32 bytes>[,...]`: the highest version seals,
 * every listed version opens. No message here ever contains a key or a sealed value.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface Keyring {
  current: number;
  keys: Map<number, Buffer>;
}

export interface Sealed {
  keyVersion: number;
  nonce: Buffer;
  ciphertext: Buffer;
  authTag: Buffer;
}

export interface SealedFor {
  organisationId: string;
  credentialId: string;
}

export type Opened = { ok: true; key: string } | { ok: false; reason: 'unlisted' | 'failed' };

export class KeyringError extends Error {}

const ENTRY = /^([1-9][0-9]{0,8}):([A-Za-z0-9+/]+={0,2})$/;

/** Throws `KeyringError` naming what is wrong (never the value). */
export function parseKeyring(value: string | undefined): Keyring {
  if (!value || !value.trim()) throw new KeyringError('AI_KEY_ENCRYPTION_KEYS is not set');
  const keys = new Map<number, Buffer>();
  for (const [i, entry] of value.split(',').entries()) {
    const m = ENTRY.exec(entry.trim());
    const key = m ? Buffer.from(m[2] ?? '', 'base64') : undefined;
    if (!m || !key || key.length !== 32)
      throw new KeyringError(
        `AI_KEY_ENCRYPTION_KEYS entry ${i + 1} is not <version>:<base64 of 32 bytes>`,
      );
    const version = Number(m[1]);
    if (keys.has(version))
      throw new KeyringError(`AI_KEY_ENCRYPTION_KEYS lists version ${version} twice`);
    keys.set(version, key);
  }
  return { current: Math.max(...keys.keys()), keys };
}

const aad = (at: SealedFor) => Buffer.from(`${at.organisationId}:${at.credentialId}`, 'utf8');

export function sealKey(ring: Keyring, plain: string, at: SealedFor): Sealed {
  const nonce = randomBytes(12);
  const key = ring.keys.get(ring.current);
  if (!key) throw new KeyringError(`AI_KEY_ENCRYPTION_KEYS has no version ${ring.current}`);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad(at));
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return { keyVersion: ring.current, nonce, ciphertext, authTag: cipher.getAuthTag() };
}

/** U8: a sealed value as one jsonb document (`connections.sealed_credentials`, push secrets). */
export interface SealedJson {
  keyVersion: number;
  nonce: string;
  ciphertext: string;
  authTag: string;
}

export const sealedToJson = (s: Sealed): SealedJson => ({
  keyVersion: s.keyVersion,
  nonce: s.nonce.toString('base64'),
  ciphertext: s.ciphertext.toString('base64'),
  authTag: s.authTag.toString('base64'),
});

export const sealedFromJson = (j: SealedJson): Sealed => ({
  keyVersion: j.keyVersion,
  nonce: Buffer.from(j.nonce, 'base64'),
  ciphertext: Buffer.from(j.ciphertext, 'base64'),
  authTag: Buffer.from(j.authTag, 'base64'),
});

/** `unlisted`: this copy does not hold that version; `failed`: listed, but it did not open. */
export function openKey(ring: Keyring, sealed: Sealed, at: SealedFor): Opened {
  const key = ring.keys.get(sealed.keyVersion);
  if (!key) return { ok: false, reason: 'unlisted' };
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.nonce);
    decipher.setAAD(aad(at));
    decipher.setAuthTag(sealed.authTag);
    const plain = Buffer.concat([decipher.update(sealed.ciphertext), decipher.final()]);
    return { ok: true, key: plain.toString('utf8') };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}
