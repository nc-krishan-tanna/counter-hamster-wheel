/**
 * The Slack connector (U12; C4 as U8 built it): messages and threads of chosen public, private
 * and shared channels, from the organisation's own Slack app. It calls Slack only through
 * `ctx.fetch`, keeps nothing between calls, and never logs (BR6.2).
 */
import type { CallContext, Connector, Credentials } from '../contract.ts';
import type { Session } from './client.ts';
import { parseCredentials } from './credentials.ts';
import { verifyPush } from './events.ts';
import { chosenChannels, listChanges } from './history.ts';
import { manifest } from './manifest.ts';
import { checkInstall, describeScopes } from './scopes.ts';
import { fetchDocument } from './thread.ts';

const open = (credentials: Credentials, ctx: CallContext): Session => ({
  ctx,
  token: parseCredentials(credentials).botToken,
});

export function createSlackConnector(): Connector {
  return {
    manifest,

    async describeScopes(credentials, ctx) {
      return describeScopes(open(credentials, ctx));
    },

    /** W1 (BR1.2): the shape of both values, then one auth.test. */
    async testConnection(credentials, ctx) {
      return { externalAccountId: await checkInstall(open(credentials, ctx)) };
    },

    async listChanges({ credentials, scopes, cursor, pageSize }, ctx) {
      return listChanges(open(credentials, ctx), scopes, cursor, pageSize);
    },

    /** NFR10.11: a thread that fails is thrown alone; U8 skips and counts it. */
    async fetchDocument({ credentials, externalId }, ctx) {
      return fetchDocument(open(credentials, ctx), externalId);
    },

    /** BR5.1: nothing is created at Slack; U8 keeps the signing secret to check events. */
    async subscribe({ credentials, scopes }, ctx) {
      const creds = parseCredentials(credentials);
      chosenChannels(scopes);
      const teamId = await checkInstall({ ctx, token: creds.botToken });
      return { subscriptionId: `slack:${teamId}`, expiresAt: null, secret: creds.signingSecret };
    },

    /** BR5.5: the address in the app's settings does not expire. */
    async renew() {
      return { expiresAt: null };
    },

    /** BR5.5: nothing to end at Slack; U8 deleting the push token refuses later events. */
    async unsubscribe() {},

    async verifyPush({ headers, body, secret }) {
      return verifyPush(headers, body, secret);
    },
  };
}
