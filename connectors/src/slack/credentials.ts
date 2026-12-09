/**
 * SlackCredentials (BR1.2, NFR5.32): the app's bot token and signing secret, checked by shape.
 * A refusal says what to fix and never carries the value.
 */
import { z } from 'zod';
import type { Credentials } from '../contract.ts';
import { authExpired, MESSAGES } from './errors.ts';

const botToken = z.string().min(1).max(300).startsWith('xoxb-');
const signingSecret = z.string().regex(/^[0-9a-f]{32}$/i);

export interface SlackCredentials {
  botToken: string;
  signingSecret: string;
}

export function parseCredentials(credentials: Credentials): SlackCredentials {
  const token = botToken.safeParse(credentials.botToken);
  if (!token.success) throw authExpired(MESSAGES.notBotToken);
  const secret = signingSecret.safeParse(credentials.signingSecret);
  if (!secret.success) throw authExpired(MESSAGES.badSigningSecret);
  return { botToken: token.data, signingSecret: secret.data };
}
