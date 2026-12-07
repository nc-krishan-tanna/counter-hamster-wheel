/**
 * GoogleCredentials (BR1.2, NFR5.13, NFR5.17): the service-account key and the Admin email,
 * checked by shape. A refusal names what is wrong and never carries any part of the value.
 */
import { z } from 'zod';
import type { Credentials } from '../contract.ts';
import { authExpired, MESSAGES } from './errors.ts';

export const MAX_KEY_CHARS = 10_000;

const keySchema = z.object({
  type: z.literal('service_account'),
  client_email: z.string().min(1).max(254),
  private_key: z.string().min(1),
  private_key_id: z.string().min(1).max(200),
});
const emailSchema = z.email().max(254);

export interface GoogleCredentials {
  clientEmail: string;
  privateKey: string;
  privateKeyId: string;
  adminEmail: string;
}

function parseKey(raw: string | undefined) {
  if (!raw || raw.length > MAX_KEY_CHARS) return null;
  try {
    const parsed = keySchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function parseCredentials(credentials: Credentials): GoogleCredentials {
  const key = parseKey(credentials.serviceAccountKey);
  if (!key) throw authExpired(MESSAGES.badKey);
  const admin = emailSchema.safeParse(credentials.adminEmail);
  if (!admin.success) throw authExpired(MESSAGES.badEmail);
  return {
    clientEmail: key.client_email,
    privateKey: key.private_key,
    privateKeyId: key.private_key_id,
    adminEmail: admin.data.toLowerCase(),
  };
}
