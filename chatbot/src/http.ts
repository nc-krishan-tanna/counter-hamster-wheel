/**
 * The one outbound HTTP wrapper (SD4): every address is checked against an allow-list built from
 * configuration before anything is sent, so a bot token can only reach the platforms' own hosts.
 * `https` is required unless `CHAT_ALLOW_TEST_HOSTS` is on (refused at start-up in production),
 * which also admits loopback stand-ins.
 */
import { Agent, fetch as undiciFetch } from 'undici';

/** What kind of address a call goes to; dynamic ones come from a verified platform request. */
export type Destination = 'static' | 'slack-response-url' | 'teams-service';

export class BlockedHostError extends Error {
  readonly host: string;
  constructor(host: string) {
    super('outbound host not allowed');
    this.host = host;
  }
}

const TEST_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export interface Outbound {
  fetch(url: string, init: RequestInit, to?: Destination): Promise<Response>;
}

export function isAllowed(
  url: URL,
  to: Destination,
  o: { slackHost: string; allowTestHosts: boolean },
) {
  if (o.allowTestHosts && TEST_HOSTS.has(url.hostname)) return true;
  if (url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  switch (to) {
    case 'static':
      return [o.slackHost, 'login.microsoftonline.com', 'login.botframework.com'].includes(host);
    case 'slack-response-url':
      return host === 'hooks.slack.com';
    case 'teams-service':
      return host.endsWith('.botframework.com') || host === 'smba.trafficmanager.net';
  }
}

/** PD4: one keep-alive agent per process; connections to the platform hosts are shared. */
export function createOutbound(o: { slackApiUrl: string; allowTestHosts: boolean }): Outbound {
  const slackHost = new URL(o.slackApiUrl).hostname.toLowerCase();
  const dispatcher = new Agent({ connections: 16, keepAliveTimeout: 30_000 });
  return {
    async fetch(raw, init, to = 'static') {
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        throw new BlockedHostError('invalid');
      }
      if (!isAllowed(url, to, { slackHost, allowTestHosts: o.allowTestHosts }))
        throw new BlockedHostError(url.hostname);
      return (await undiciFetch(url, { ...init, dispatcher } as never)) as unknown as Response;
    },
  };
}
