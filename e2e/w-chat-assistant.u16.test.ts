/**
 * U16 end-to-end check (cicd-pipeline.md), against the running containers through Caddy, with the
 * same command shape as W7 (E2E_BASE_HOSTS=<A host>,<B host>, E2E_CA_FILE and the SEED_* variables
 * of the stack) and the stack started with `compose.chat-test.yaml`, which adds a stand-in for
 * Slack's Web API (e2e/stubs/slack-stub.ts) and points the `chatbot` and the `api` at it. The stub is
 * read on 127.0.0.1:4000 (E2E_SLACK_STUB_URL).
 *
 * Organisation A's Admin links a Slack workspace through `/v1/chat-workspaces`; a Contributor asks
 * a question signed the way Slack signs it; step 1 arrives within 5 s as a private (ephemeral)
 * reply; a question nothing answers brings the gap buttons; "Raise a gap" creates a gap request that
 * the Admin sees; and the Admin removes the link. Teams is covered by unit and integration tests.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { beforeAll, describe, expect, it } from 'vitest';
import { seedEmail } from '../db/src/seed.ts';

const [hostA, hostB] = (process.env.E2E_BASE_HOSTS ?? '').split(',').map((h) => h.trim());
const port = Number(process.env.E2E_PORT || 443);
const ca = process.env.E2E_CA_FILE ? readFileSync(process.env.E2E_CA_FILE) : undefined;
const stubUrl = process.env.E2E_SLACK_STUB_URL ?? 'http://127.0.0.1:4000';
/** Where the chatbot itself reaches the stub (it shares the stub's network namespace). */
const stubFromChatbot = 'http://127.0.0.1:4000';
const run = randomUUID().slice(0, 8);

const seed = (address: string, name: string) => {
  const key = `SEED_${address.toUpperCase().replace(/-/g, '_')}_${name}`;
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set`);
  return value;
};

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  json: () => any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

function call(
  host: string,
  method: string,
  path: string,
  o: {
    cookie?: string;
    body?: unknown;
    /** Sent as is (Slack signs the exact bytes). */
    raw?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<Reply> {
  const authority = `${host}${port === 443 ? '' : `:${port}`}`;
  const headers: Record<string, string> = {
    host: authority,
    accept: 'application/json',
    ...o.headers,
  };
  if (o.cookie) headers.cookie = o.cookie;
  if (method !== 'GET' && o.cookie) headers.origin = `https://${authority}`;
  const payload = o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body));
  if (payload && !headers['content-type']) headers['content-type'] = 'application/json';
  const connect =
    process.env.E2E_CONNECT_HOST ?? (host.endsWith('.localhost') ? '127.0.0.1' : host);
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      { host: connect, port, servername: host, method, path, headers, ca },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (body += c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body,
            json: () => JSON.parse(body),
          }),
        );
      },
    );
    req.on('error', reject);
    req.setTimeout(40_000, () => req.destroy(new Error(`timeout: ${method} ${path}`)));
    if (payload) req.write(payload);
    req.end();
  });
}

const cookiesOf = (r: Reply) =>
  ([] as string[])
    .concat(r.headers['set-cookie'] ?? [])
    .map((c) => c.split(';')[0])
    .join('; ');

interface StubCall {
  path: string;
  authorization: string | undefined;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}
const stubCalls = async () =>
  ((await (await fetch(`${stubUrl}/_calls`)).json()) as { calls: StubCall[] }).calls;

/** Waits for Slack to be told something that `match` accepts; resolves with the call and the wait. */
async function slackReceived(match: (c: StubCall) => boolean, timeoutMs: number) {
  const started = Date.now();
  for (;;) {
    const found = (await stubCalls()).find(match);
    if (found) return { call: found, seconds: (Date.now() - started) / 1000 };
    if (Date.now() - started > timeoutMs) throw new Error('Slack was not told within the time');
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe('U16: the chat assistant through the containers', () => {
  if (!hostA || !hostB) throw new Error('E2E_BASE_HOSTS must name two hosts: <A host>,<B host>');
  const orgA = hostA.split('.')[0]!;
  const team = `TE2E${run.toUpperCase()}`;
  const botToken = `xoxb-e2e-${team}`;
  const signingSecret = randomUUID();
  const slackUser = `UE2E${run.toUpperCase()}`;
  const channel = `CE2E${run.toUpperCase()}`;
  let owner: string;
  let ownerId: string;
  let linkId: string;

  const signIn = async (who: 'owner' | 'contributor') => {
    const res = await call(hostA, 'POST', '/api/auth/sign-in/email', {
      body: {
        email: seedEmail(who, orgA),
        password: seed(orgA, `${who.toUpperCase()}_PASSWORD`),
      },
    });
    expect(res.status, res.body).toBe(200);
    return cookiesOf(res);
  };

  /** A Slack event for this workspace, signed with the app's signing secret. */
  const sendEvent = async (text: string, ts: string) => {
    const body = JSON.stringify({
      type: 'event_callback',
      team_id: team,
      event_id: `Ev${randomUUID()}`,
      event: { type: 'app_mention', channel, user: slackUser, text: `<@UBOT> ${text}`, ts },
    });
    const stamp = String(Math.floor(Date.now() / 1000));
    const signature = `v0=${createHmac('sha256', signingSecret).update(`v0:${stamp}:${body}`).digest('hex')}`;
    const started = Date.now();
    const res = await call(hostA, 'POST', '/chat/slack/events', {
      raw: body,
      headers: { 'x-slack-request-timestamp': stamp, 'x-slack-signature': signature },
    });
    return { res, ackSeconds: (Date.now() - started) / 1000 };
  };

  beforeAll(async () => {
    owner = await signIn('owner');
    ownerId = (await call(hostA, 'GET', '/v1/me', { cookie: owner })).json().id;
    const reset = await fetch(`${stubUrl}/_calls`, { method: 'DELETE' });
    expect(reset.ok, `the Slack stub answers at ${stubUrl}`).toBe(true);
    // The stub's idea of who this Slack user is: organisation A's Contributor, by work email.
    await fetch(`${stubUrl}/_users/${slackUser}`, {
      method: 'PUT',
      body: JSON.stringify({ email: seedEmail('contributor', orgA) }),
    });
  });

  it('A: link a Slack workspace, ask a question, get step 1 privately, raise a gap, remove the link', async () => {
    // An approved item the question can find.
    const word = `zeppelin${run}`;
    const created = await call(hostA, 'POST', '/v1/proposals', {
      cookie: owner,
      headers: { 'idempotency-key': randomUUID() },
      body: {
        kind: 'create',
        reason: `U16 e2e ${run}`,
        changes: {
          title: `U16 ${word} rule`,
          type: 'process',
          content: `${word} content.`,
          owners: [{ kind: 'user', ref_id: ownerId }],
        },
      },
    });
    expect(created.status, created.body).toBe(201);
    const { proposalId } = created.json() as { proposalId: string };
    const approved = await call(hostA, 'POST', `/v1/proposals/${proposalId}/decisions`, {
      cookie: owner,
      body: { outcome: 'approve' },
      headers: { 'if-match': `"${proposalId}:open"` },
    });
    expect(approved.status, approved.body).toBe(201);

    // The Admin links the workspace: the keys are checked with Slack (the stub) and sealed.
    const linked = await call(hostA, 'POST', '/v1/chat-workspaces', {
      cookie: owner,
      body: { platform: 'slack', credentials: { botToken, signingSecret } },
    });
    expect(linked.status, linked.body).toBe(201);
    const workspace = linked.json().chatWorkspace as Record<string, unknown>;
    linkId = workspace.chatWorkspaceLinkId as string;
    expect(workspace).toMatchObject({ platform: 'slack', externalWorkspaceId: team });
    expect(linked.body, 'keys are never returned').not.toContain(botToken);
    expect(linked.body).not.toContain(signingSecret);

    // A signed question: acknowledged at once, then step 1 arrives as a private reply.
    const ts1 = `${Math.floor(Date.now() / 1000)}.000100`;
    const asked = await sendEvent(`what is the ${word} rule?`, ts1);
    expect(asked.res.status, asked.res.body).toBe(200);
    expect(asked.ackSeconds).toBeLessThan(1);
    const stepOne = await slackReceived(
      (c) => c.path === '/api/chat.postEphemeral' && c.body?.thread_ts === ts1,
      5_000,
    );
    expect(stepOne.seconds).toBeLessThan(5);
    expect(stepOne.call.authorization).toBe(`Bearer ${botToken}`);
    expect(stepOne.call.body).toMatchObject({ channel, user: slackUser });
    expect(JSON.stringify(stepOne.call.body)).toContain(word);
    const publicPosts = (await stubCalls()).filter(
      (c) => c.path === '/api/chat.postMessage' && c.body?.channel === channel,
    );
    expect(publicPosts, 'nothing is posted to the channel').toEqual([]);

    // A question nothing answers: the reply says so and offers the gap buttons.
    const nothing = `qzv${run}nomatch`;
    const ts2 = `${Math.floor(Date.now() / 1000)}.000200`;
    expect((await sendEvent(`what is ${nothing}?`, ts2)).res.status).toBe(200);
    const noMatch = await slackReceived(
      (c) =>
        c.path === '/api/chat.postEphemeral' &&
        c.body?.thread_ts === ts2 &&
        JSON.stringify(c.body).includes('Raise a gap'),
      10_000,
    );
    const buttons = (
      noMatch.call.body.blocks as {
        type: string;
        elements?: { text: { text: string }; value: string }[];
      }[]
    ).flatMap((b) => (b.type === 'actions' ? (b.elements ?? []) : []));
    const raise = buttons.find((b) => b.text.text === 'Raise a gap');
    expect(raise, 'the reply carries a "Raise a gap" button').toBeDefined();

    // Clicking it, signed like Slack's interaction, creates a gap request.
    const responseUrl = `${stubFromChatbot}/response/${run}`;
    const click = `payload=${encodeURIComponent(
      JSON.stringify({
        type: 'block_actions',
        user: { id: slackUser },
        team: { id: team },
        response_url: responseUrl,
        actions: [{ action_id: 'gap_0', value: raise!.value }],
      }),
    )}`;
    const stamp = String(Math.floor(Date.now() / 1000));
    const signature = `v0=${createHmac('sha256', signingSecret).update(`v0:${stamp}:${click}`).digest('hex')}`;
    const clicked = await call(hostA, 'POST', '/chat/slack/interactions', {
      raw: click,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-slack-request-timestamp': stamp,
        'x-slack-signature': signature,
      },
    });
    expect(clicked.status, clicked.body).toBe(200);
    await slackReceived((c) => c.path === `/response/${run}`, 10_000);

    // The Admin (an Approver) sees the gap.
    let seen = false;
    for (let attempt = 0; attempt < 50 && !seen; attempt += 1) {
      const gaps = await call(hostA, 'GET', '/v1/gap-requests?status=open&limit=50', {
        cookie: owner,
      });
      expect(gaps.status, gaps.body).toBe(200);
      seen = (gaps.json().gapRequests as { question: string }[]).some((g) =>
        g.question.includes(nothing),
      );
      if (!seen) await new Promise((r) => setTimeout(r, 200));
    }
    expect(seen, 'the gap request appears for the Admin').toBe(true);

    // The Admin removes the app.
    const removed = await call(hostA, 'DELETE', `/v1/chat-workspaces/${linkId}`, { cookie: owner });
    expect(removed.status, removed.body).toBe(204);
    const list = await call(hostA, 'GET', '/v1/chat-workspaces', { cookie: owner });
    expect(list.status, list.body).toBe(200);
    expect(
      (list.json().chatWorkspaces as { chatWorkspaceLinkId: string }[]).map(
        (w) => w.chatWorkspaceLinkId,
      ),
    ).not.toContain(linkId);
  });
});
