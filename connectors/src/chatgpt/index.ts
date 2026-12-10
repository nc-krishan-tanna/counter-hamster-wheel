/**
 * U13: the ChatGPT projects connector (BR1.1, as decided: export upload only). It reads uploaded
 * ChatGPT data exports through `readExport` and calls nothing: no request is ever made, so the
 * other operations answer from what they are (NFR5.33).
 */
import { ConnectorError, type Connector } from '../contract.ts';
import { readExport } from './export/read-export.ts';
import { KIND_ID, manifest } from './manifest.ts';

export const CHATGPT_KIND = KIND_ID;

export function createChatGptConnector(): Connector {
  return {
    manifest,
    async describeScopes() {
      // BR2.1: projects are chosen per export, so there is nothing to choose here.
      return [];
    },
    async testConnection() {
      // BR6.2: an export-only connection has no account.
      return { externalAccountId: null };
    },
    async listChanges() {
      return { changes: [], nextCursor: null, hasMore: false };
    },
    async fetchDocument() {
      throw new ConnectorError(
        'not-supported',
        'this connection imports ChatGPT export files only',
      );
    },
    readExport: (input) => readExport(input),
  };
}
