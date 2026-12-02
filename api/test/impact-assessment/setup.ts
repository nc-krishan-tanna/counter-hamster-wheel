/**
 * U5 business-logic fixture: U3's knowledge-graph fixture, U4's stub provider and a real AI gateway
 * pointed at it (Anthropic format), the impact assessment wired to both, and helpers to configure
 * an organisation's model and to read the data section of a prompt.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { Registry } from 'prom-client';
import { createAiGateway } from '../../src/ai-gateway/complete.ts';
import { insertCredential, saveConfig } from '../../src/ai-gateway/repo.ts';
import { parseKeyring, sealKey } from '../../src/ai-gateway/seal.ts';
import { createImpactAssessment, type AssessDeps } from '../../src/impact-assessment/assess.ts';
import { startStubProvider, type StubProvider } from '../../../test/stub-model-provider.ts';
import { kgFixture, type KgFixture } from '../kg-fixture.ts';
import type { OrgName } from '../u2-fixture.ts';

export interface PromptData {
  changes: { action: string; itemId?: string; type: string; title: string; content: string }[];
  candidates: { itemId: string; type: string; title: string; content: string }[];
}

/** The JSON inside the prompt's data section (U4's `promptWithData`). */
export function dataOf(prompt: string): PromptData {
  const m = /<<DATA (\w+)>>\n([\s\S]*)\n<<END DATA \1>>/.exec(prompt);
  if (!m?.[2]) throw new Error('prompt has no data section');
  return JSON.parse(m[2]) as PromptData;
}

const percent = (text: string) => /(\d+)%/.exec(text)?.[1];

/**
 * An honest model for tests: a candidate about a discount with another percentage than a change
 * about a discount contradicts it.
 */
export function honest(prompt: string) {
  const d = dataOf(prompt);
  const contradictions = d.candidates.flatMap((c) =>
    d.changes.some(
      (ch) =>
        /discount/i.test(ch.content) &&
        /discount/i.test(c.content) &&
        percent(ch.content) !== undefined &&
        percent(c.content) !== undefined &&
        percent(ch.content) !== percent(c.content),
    )
      ? [{ itemId: c.itemId, explanation: `Discount ${percent(c.content)}% conflicts.` }]
      : [],
  );
  return { contradictions };
}

export interface U5Fixture extends KgFixture {
  stub: StubProvider;
  registry: Registry;
  logs: Record<string, unknown>[];
  gateway: ReturnType<typeof createAiGateway>;
  assessment(over?: Partial<AssessDeps>): ReturnType<typeof createImpactAssessment>;
  configureModel(org: OrgName): Promise<void>;
  removeModel(): Promise<void>;
  closeAll(): Promise<void>;
}

export async function u5Fixture(): Promise<U5Fixture> {
  const f = await kgFixture();
  const stub = await startStubProvider();
  const ring = parseKeyring(`1:${randomBytes(32).toString('base64')}`);
  const registry = new Registry();
  const logs: Record<string, unknown>[] = [];
  const log = (line: Record<string, unknown>) => void logs.push(line);
  const gateway = createAiGateway({
    db: f.db,
    installMode: 'self-hosted',
    keyring: ring,
    providerBaseURL: { anthropic: `${stub.url}/v1` },
    registry,
    log,
  });
  return {
    ...f,
    stub,
    registry,
    logs,
    gateway,
    assessment: (over = {}) =>
      createImpactAssessment({ db: f.db, gateway, registry, log, ...over }),
    async configureModel(org) {
      await f.inOrg(org, async (trx) => {
        const id = randomUUID();
        const sealed = sealKey(ring, `test-key-not-real-${org}`, {
          organisationId: f.s[org].organisationId,
          credentialId: id,
        });
        await insertCredential(trx, { id, ...sealed, createdBy: f.s[org].ownerId });
        await saveConfig(trx, {
          main: {
            connection: 'provider',
            provider: 'anthropic',
            endpoint: null,
            model: `${org}-model`,
            credentialId: id,
          },
          light: null,
          updatedBy: f.s[org].ownerId,
        });
      });
    },
    async removeModel() {
      await f.su('DELETE FROM ai_model_configs');
      await f.su('DELETE FROM ai_provider_credentials');
    },
    async closeAll() {
      await stub.close();
      await f.close();
    },
  };
}
