/**
 * ChatGptManifest (BR1.1, as decided at Code Generation: export upload only). The Compliance API
 * link is deferred, so the kind asks for no credentials and is never scheduled (BR6.5).
 */
import { CONTRACT_VERSION, type Manifest } from '../contract.ts';

export const KIND_ID = 'chatgpt-projects';
/** BR5.1: the largest export accepted, 200 MB. */
export const MAX_EXPORT_BYTES = 209_715_200;

export const manifest: Manifest = {
  kindId: KIND_ID,
  displayName: 'ChatGPT projects',
  contractVersion: CONTRACT_VERSION,
  scopeKinds: ['project'],
  credentialFields: [],
  pushMode: 'none',
  exportImport: {
    label: 'ChatGPT data export (.zip)',
    mediaTypes: ['application/zip'],
    maxBytes: MAX_EXPORT_BYTES,
  },
};
