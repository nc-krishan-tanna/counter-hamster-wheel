/**
 * MicrosoftCredentials (BR1.2, NFR5.25): the tenant id, the client id and the client secret of an
 * app registration, checked by shape. A refusal names the field and never carries its value.
 */
import type { Credentials } from '../contract.ts';
import { authExpired, MESSAGES } from './errors.ts';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_SECRET_CHARS = 500;

export interface MicrosoftCredentials {
  tenantId: string;
  clientId: string;
  clientSecret: string;
}

export function parseCredentials(credentials: Credentials): MicrosoftCredentials {
  const { tenantId, clientId, clientSecret } = credentials;
  if (!tenantId || !GUID.test(tenantId)) throw authExpired(MESSAGES.badTenant);
  if (!clientId || !GUID.test(clientId)) throw authExpired(MESSAGES.badClient);
  if (!clientSecret || clientSecret.length > MAX_SECRET_CHARS)
    throw authExpired(MESSAGES.badSecret);
  return { tenantId: tenantId.toLowerCase(), clientId: clientId.toLowerCase(), clientSecret };
}
