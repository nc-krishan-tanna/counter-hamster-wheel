/**
 * GoogleManifest (BR1.1) and the one list of Google scopes U10 asks for (BR1.4, NFR5.12): all
 * read-only. No other file names a Google scope.
 */
import { CONTRACT_VERSION, type Manifest } from '../contract.ts';

export const KIND_ID = 'google-workspace';

export const READ_ONLY_SCOPES: readonly string[] = Object.freeze([
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/spreadsheets.readonly',
  'https://www.googleapis.com/auth/meetings.space.readonly',
  'https://www.googleapis.com/auth/admin.directory.customer.readonly',
  'https://www.googleapis.com/auth/admin.directory.user.readonly',
  'https://www.googleapis.com/auth/admin.directory.group.readonly',
  'https://www.googleapis.com/auth/admin.directory.group.member.readonly',
]);

export const manifest: Manifest = {
  kindId: KIND_ID,
  displayName: 'Google Workspace',
  contractVersion: CONTRACT_VERSION,
  scopeKinds: ['folder', 'meeting'],
  credentialFields: [
    { name: 'serviceAccountKey', label: 'Service account key (JSON)', secret: true },
    { name: 'adminEmail', label: 'Admin email the service account acts as', secret: false },
  ],
  pushMode: 'webhook',
};
