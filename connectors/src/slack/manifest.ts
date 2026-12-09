/**
 * SlackManifest (BR1.1) and the one list of Slack bot permissions U12 needs (BR1.4, NFR5.27):
 * read permissions plus joining chosen public channels. No other file names a permission.
 */
import { CONTRACT_VERSION, type Manifest } from '../contract.ts';

export const KIND_ID = 'slack';

export const REQUIRED_PERMISSIONS: readonly string[] = Object.freeze([
  'channels:read',
  'groups:read',
  'channels:history',
  'groups:history',
  'users:read',
  'channels:join',
]);

export const manifest: Manifest = {
  kindId: KIND_ID,
  displayName: 'Slack',
  contractVersion: CONTRACT_VERSION,
  scopeKinds: ['channel'],
  credentialFields: [
    { name: 'botToken', label: 'Bot user OAuth token', secret: true },
    { name: 'signingSecret', label: 'Signing secret', secret: true },
  ],
  pushMode: 'webhook',
  pushSetup: 'manual',
};
