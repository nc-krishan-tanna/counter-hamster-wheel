/**
 * U3 HTTP fixture: U1's app harness with helpers that make knowledge through the real proposal
 * and decision routes (U1's decide path drives KnowledgeGraphWriter until U6).
 */
import { randomUUID } from 'node:crypto';
import type { ProposalChanges } from '@ce/db/schema';
import { apiFixture, type ApiFixture, type Org } from './harness.ts';

export interface U3Api extends ApiFixture {
  owner: Record<Org, string>;
  /** Proposes (as the owner) and approves; returns the item id and new version id. */
  create(
    org: Org,
    changes: Partial<ProposalChanges>,
  ): Promise<{ itemId: string; versionId: string }>;
  change(org: Org, itemId: string, changes: ProposalChanges): Promise<{ versionId: string }>;
  /** A raw proposal answer, for tests that expect a refusal. */
  propose(
    org: Org,
    body: object,
  ): Promise<{ proposalId: string; statusCode: number; json: unknown }>;
  decide(org: Org, proposalId: string): Promise<{ statusCode: number; json: unknown }>;
  get(org: Org, url: string, cookie?: string): Promise<{ statusCode: number; json: () => any }>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export async function u3Api(): Promise<U3Api> {
  const f = await apiFixture();
  const owner = {
    acme: await f.signIn('acme', 'owner'),
    globex: await f.signIn('globex', 'owner'),
  };

  const propose = async (org: Org, body: object) => {
    const res = await f.call({
      method: 'POST',
      url: '/v1/proposals',
      org,
      cookie: owner[org],
      headers: { 'idempotency-key': randomUUID() },
      body,
    });
    return {
      proposalId: res.json().proposalId as string,
      statusCode: res.statusCode,
      json: res.json(),
    };
  };
  const decide = async (org: Org, proposalId: string) => {
    const res = await f.call({
      method: 'POST',
      url: `/v1/proposals/${proposalId}/decisions`,
      org,
      cookie: owner[org],
      headers: { 'if-match': `"${proposalId}:open"` },
      body: { outcome: 'approve' },
    });
    return { statusCode: res.statusCode, json: res.json() };
  };
  const current = async (org: Org, itemId: string) =>
    (await f.call({ url: `/v1/items/${itemId}`, org, cookie: owner[org] })).json().version
      .versionId as string;

  return {
    ...f,
    owner,
    propose,
    decide,
    async create(org, changes) {
      const p = await propose(org, {
        kind: 'create',
        reason: 'Needed',
        changes: {
          title: 'Item',
          type: 'process',
          content: 'Content',
          owners: [{ kind: 'user', ref_id: f.s[org].ownerId }],
          ...changes,
        },
      });
      if (p.statusCode !== 201)
        throw new Error(`propose ${p.statusCode} ${JSON.stringify(p.json)}`);
      const d = await decide(org, p.proposalId);
      if (d.statusCode !== 201) throw new Error(`decide ${d.statusCode} ${JSON.stringify(d.json)}`);
      return {
        itemId: (p.json as { itemId: string }).itemId,
        versionId: (d.json as { versionId: string }).versionId,
      };
    },
    async change(org, itemId, changes) {
      const p = await propose(org, {
        kind: 'change',
        itemId,
        baseVersionId: await current(org, itemId),
        reason: 'Changed',
        changes,
      });
      if (p.statusCode !== 201)
        throw new Error(`propose ${p.statusCode} ${JSON.stringify(p.json)}`);
      const d = await decide(org, p.proposalId);
      if (d.statusCode !== 201) throw new Error(`decide ${d.statusCode} ${JSON.stringify(d.json)}`);
      return { versionId: (d.json as { versionId: string }).versionId };
    },
    async get(org, url, cookie) {
      const res = await f.call({ url, org, cookie: cookie ?? owner[org] });
      return { statusCode: res.statusCode, json: () => res.json() };
    },
  };
}
