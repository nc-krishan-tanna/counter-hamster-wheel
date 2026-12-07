/**
 * The Google Workspace connector (U10; C4 as U8 built it): Drive documents and Meet transcripts
 * for the folders, shared drives and organisers an Admin chose. It calls Google only through
 * `ctx.fetch`, keeps nothing but an in-memory token cache, and never logs (BR6.2).
 */
import type { Connector } from '../contract.ts';
import { getJson } from './client.ts';
import { parseCredentials } from './credentials.ts';
import { authExpired, isRefusal, MESSAGES, notSupported } from './errors.ts';
import { fetchDocument } from './fetch-document.ts';
import { listChanges } from './listing.ts';
import { manifest } from './manifest.ts';
import { subscribe, unsubscribe, verifyPush } from './push.ts';
import { customerSchema } from './schemas.ts';
import { describeScopes } from './scopes.ts';
import { adminToken } from './subjects.ts';
import { openSession } from './token.ts';

export function createGoogleConnector(): Connector {
  return {
    manifest,

    async describeScopes(credentials, ctx) {
      return describeScopes(openSession(ctx, parseCredentials(credentials)));
    },

    /** W1 (BR1.2): a fresh token, never cached, so a revoked key always fails the test. */
    async testConnection(credentials, ctx) {
      const s = openSession(ctx, parseCredentials(credentials), { useCache: false });
      try {
        const customer = await getJson(
          ctx,
          {
            host: 'admin',
            path: '/admin/directory/v1/customers/my_customer',
            token: await adminToken(s),
          },
          'directory.customers.get',
          customerSchema,
        );
        return { externalAccountId: customer.id };
      } catch (error) {
        if (isRefusal(error, 403)) throw authExpired(MESSAGES.notSuperAdmin);
        throw error;
      }
    },

    async listChanges({ credentials, scopes, cursor, pageSize }, ctx) {
      return listChanges(openSession(ctx, parseCredentials(credentials)), scopes, cursor, pageSize);
    },
    async fetchDocument({ credentials, externalId }, ctx) {
      return fetchDocument(openSession(ctx, parseCredentials(credentials)), externalId);
    },

    async subscribe({ credentials, scopes, callbackUrl }, ctx) {
      return subscribe(openSession(ctx, parseCredentials(credentials)), scopes, callbackUrl);
    },

    /** BR5.2: Drive channels cannot be extended; U8 subscribes afresh (BR5.7). */
    async renew() {
      throw notSupported(MESSAGES.noRenew);
    },

    async unsubscribe({ credentials, subscriptionId }, ctx) {
      await unsubscribe(openSession(ctx, parseCredentials(credentials)), subscriptionId);
    },

    async verifyPush({ headers, secret }) {
      return verifyPush(headers, secret);
    },
  };
}
