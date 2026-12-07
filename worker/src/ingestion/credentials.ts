/**
 * Opens a connection's sealed credentials with their binding (security design, Credentials): the
 * organisation and `connection:<id>`, so a value copied from another connection fails. Null when
 * they are missing or do not open; the caller decides what that means.
 */
import { openKey, sealedFromJson, type Keyring, type SealedJson } from '@ce/db/ai-key-seal';
import type { Credentials } from '@ce/connectors/contract';

export function openCredentials(
  keyring: Keyring,
  sealed: SealedJson | null,
  organisationId: string,
  connectionId: string,
): Credentials | null {
  if (!sealed) return null;
  const opened = openKey(keyring, sealedFromJson(sealed), {
    organisationId,
    credentialId: `connection:${connectionId}`,
  });
  if (!opened.ok) return null;
  try {
    return JSON.parse(opened.key) as Credentials;
  } catch {
    return null;
  }
}
