/**
 * MicrosoftManifest (BR1.1) and the one list of Microsoft Graph application permissions U11 needs
 * (BR1.4, NFR5.19): all read-only. No other file names a permission.
 */
import { CONTRACT_VERSION, type Manifest } from '../contract.ts';

export const KIND_ID = 'microsoft-365';

export const REQUIRED_PERMISSIONS: readonly string[] = Object.freeze([
  'Sites.Read.All',
  'Files.Read.All',
  'Team.ReadBasic.All',
  'Channel.ReadBasic.All',
  'ChannelMessage.Read.All',
  'Chat.Read.All',
  'OnlineMeetings.Read.All',
  'OnlineMeetingTranscript.Read.All',
  'User.Read.All',
  'GroupMember.Read.All',
]);

export const manifest: Manifest = {
  kindId: KIND_ID,
  displayName: 'Microsoft 365',
  contractVersion: CONTRACT_VERSION,
  scopeKinds: ['folder', 'channel', 'meeting'],
  credentialFields: [
    { name: 'tenantId', label: 'Directory (tenant) ID', secret: false },
    { name: 'clientId', label: 'Application (client) ID', secret: false },
    { name: 'clientSecret', label: 'Client secret', secret: true },
  ],
  pushMode: 'webhook',
};
