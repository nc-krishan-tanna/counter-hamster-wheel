import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseKeyring } from '../../src/ai-gateway/seal.ts';
import { insertApprovedItem, type ItemFixture } from '../../../test/fixtures.ts';
import { startStubProvider, type StubProvider } from '../../../test/stub-model-provider.ts';
import { u2Api, type U2Api } from '../http/u2-harness.ts';
import { saveModel, u14Replies } from '../query/api-helpers.ts';

/**
 * NFR14.1, NFR14.2 (U15 SD5, SD9): the `ask` tool and the agent list route act as organisation B
 * (Globex) next to organisation A's (Acme) knowledge and agents, and get nothing of A's back.
 */
describe('U15 organisations kept apart', () => {
  let f: U2Api;
  let stub: StubProvider;
  let rule: ItemFixture;

  beforeAll(async () => {
    stub = await startStubProvider();
    stub.respond = u14Replies;
    f = await u2Api({
      ai: {
        keyring: parseKeyring(`1:${randomBytes(32).toString('base64')}`),
        providerBaseURL: { anthropic: `${stub.url}/v1` },
      },
    });
    await saveModel(f, await f.ownerCookie('globex'), 'globex');
    rule = await insertApprovedItem(f.t, f.s.acme, {
      title: 'Acme zeppelin rule',
      content: 'Zeppelins dock at gate four.',
    });
  });
  afterAll(async () => {
    await f.close();
    await stub.close();
  });

  it('isolation: tool ask', async () => {
    const res = await f.call({
      method: 'POST',
      url: '/mcp',
      org: 'globex',
      token: f.s.globex.agent.token,
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'ask', arguments: { question: 'zeppelin' } },
      },
    });
    expect(res.statusCode, res.body).toBe(200);
    const text = (res.json().result.content as { text: string }[])[0]!.text;
    const answer = JSON.parse(text) as {
      status: string;
      citations: unknown[];
      results?: unknown[];
    };
    expect(answer.status).toBe('no-match');
    expect(answer.citations).toEqual([]);
    expect(answer.results ?? []).toEqual([]);
    expect(text).not.toContain(rule.itemId);
    expect(text).not.toContain('Zeppelins dock');
  });

  it('isolation: GET /v1/service-accounts', async () => {
    const globex = await f.ownerCookie('globex');
    const own = await f.call({ url: '/v1/service-accounts', org: 'globex', cookie: globex });
    expect(own.statusCode, own.body).toBe(200);
    const ids = (own.json().serviceAccounts as { serviceAccountId: string }[]).map(
      (a) => a.serviceAccountId,
    );
    expect(ids).toEqual([f.s.globex.agent.serviceAccountId]);
    expect(ids).not.toContain(f.s.acme.agent.serviceAccountId);
    // Globex's Admin at Acme's address is refused as not-found.
    const across = await f.call({ url: '/v1/service-accounts', org: 'acme', cookie: globex });
    expect(across.statusCode).toBe(404);
  });
});
