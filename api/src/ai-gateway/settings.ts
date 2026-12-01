/**
 * Model settings for Admins (W1, W2, W5; BR1.1 to BR1.6, BR2.1 to BR2.4, BR4.1). A save checks
 * every field, then in one transaction seals each new key, writes the settings as untested and
 * deletes the keys they replace; then it runs the connection test unless the organisation's
 * `ai_model_test` limit is used up (NFR5.7). Reads never decrypt and never return a key.
 */
import { randomUUID } from 'node:crypto';
import type { AiConnection, AiProvider } from '@ce/db/schema';
import type { Principal } from '../access/principal.ts';
import { hitLimit, LIMITS } from '../access/rate-limits.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import { ProblemError, type FieldError } from '../domain/errors.ts';
import { checkEndpointAddress } from './address-guard.ts';
import type { AiGateway, GatewayDeps } from './complete.ts';
import { TEST_TIMEOUT_MS, testConnection } from './connection-test.ts';
import {
  getConfig,
  insertCredential,
  recordTest,
  removeConfig,
  saveConfig,
  type ChoiceRow,
  type ConfigRow,
} from './repo.ts';
import { sealKey } from './seal.ts';
import type { ConnectionTestResult, Tier } from './types.ts';

export const AI_PROVIDERS: readonly AiProvider[] = ['anthropic', 'openai', 'google', 'mistral'];
const CONNECTIONS: readonly AiConnection[] = ['provider', 'openai-compatible'];

/** NFR15.1: shown beside the provider choice. */
export const PROVIDER_NOTICE =
  'Content sent to the AI model goes to the provider or endpoint you choose and is processed under that provider’s terms and in its regions.';
/** NFR5.5: a self-hosted `http` endpoint. */
export const UNENCRYPTED_NOTICE =
  'Traffic to this endpoint is not encrypted (http). Use it only on a network you trust.';

export interface ChoiceInput {
  connection?: string;
  provider?: string;
  endpoint?: string;
  model?: string;
  /** Write-only. Absent keeps the tier's stored key while its provider or endpoint is unchanged. */
  key?: string;
}

export interface SaveInput {
  main?: ChoiceInput;
  light?: ChoiceInput | null;
}

export interface ChoiceView {
  connection: AiConnection;
  provider?: AiProvider;
  endpoint?: string;
  model: string;
  keyStatus: { set: boolean; setAt?: Date; needsReentry: boolean };
  notice?: string;
}

export type ModelSettingsView =
  | { configured: false; notice: string }
  | {
      configured: true;
      main: ChoiceView;
      light?: ChoiceView;
      status: ConfigRow['status'];
      lastTestedAt?: Date;
      lastTestResult?: ConnectionTestResult;
      updatedBy: string;
      updatedAt: Date;
      notice: string;
    };

type ConfiguredView = Extract<ModelSettingsView, { configured: true }>;

function requireAdmin(actor: Principal) {
  if (actor.role !== 'Admin') throw new ProblemError('forbidden');
}

function choiceView(choice: ChoiceRow, keys: ConfigRow['keys']): ChoiceView {
  const key = choice.credentialId ? keys[choice.credentialId] : undefined;
  return {
    connection: choice.connection,
    ...(choice.provider ? { provider: choice.provider } : {}),
    ...(choice.endpoint ? { endpoint: choice.endpoint } : {}),
    model: choice.model,
    keyStatus: key
      ? { set: true, setAt: key.setAt, needsReentry: key.needsReentry }
      : { set: false, needsReentry: false },
    // Hosted refuses http at save, so only a self-hosted endpoint can carry it.
    ...(choice.endpoint?.startsWith('http:') ? { notice: UNENCRYPTED_NOTICE } : {}),
  };
}

export function viewOf(config: ConfigRow | undefined): ModelSettingsView {
  if (!config) return { configured: false, notice: PROVIDER_NOTICE };
  return {
    configured: true,
    main: choiceView(config.main, config.keys),
    ...(config.light ? { light: choiceView(config.light, config.keys) } : {}),
    status: config.status,
    ...(config.lastTestedAt ? { lastTestedAt: config.lastTestedAt } : {}),
    ...(config.lastTestResult ? { lastTestResult: config.lastTestResult } : {}),
    updatedBy: config.updatedBy,
    updatedAt: config.updatedAt,
    notice: PROVIDER_NOTICE,
  };
}

interface CheckedChoice {
  choice: Omit<ChoiceRow, 'credentialId'>;
  newKey?: string;
}

export function createModelSettings(
  deps: GatewayDeps,
  gateway: AiGateway,
  options: { testTimeoutMs?: number } = {},
) {
  const log = deps.log ?? (() => undefined);
  const inOrg = <T>(actor: Principal, fn: Parameters<typeof withOrganisation<T>>[2]) =>
    withOrganisation(deps.db, actor.organisationId, fn);

  /** BR1.2 to BR1.4: every field fault of one tier, named `<tier>.<field>`. */
  async function check(tier: Tier, input: ChoiceInput, errors: FieldError[]) {
    const field = (name: string, message: string, code?: string) =>
      errors.push({ field: `${tier}.${name}`, message, ...(code ? { code } : {}) });
    const before = errors.length;
    const connection = input.connection as AiConnection;
    if (!CONNECTIONS.includes(connection))
      field('connection', 'Choose provider or openai-compatible.');
    const model = typeof input.model === 'string' ? input.model.trim() : '';
    if (model.length < 1 || model.length > 200)
      field('model', 'Give the model name (1 to 200 characters).');
    if (
      input.key !== undefined &&
      (typeof input.key !== 'string' || input.key.length < 1 || input.key.length > 1000)
    )
      field('key', 'A key is 1 to 1,000 characters.');
    let endpoint: string | null = null;
    let provider: AiProvider | null = null;
    if (connection === 'provider') {
      provider = input.provider as AiProvider;
      if (!AI_PROVIDERS.includes(provider))
        field('provider', 'Choose anthropic, openai, google or mistral.');
    }
    if (connection === 'openai-compatible') {
      endpoint = typeof input.endpoint === 'string' ? input.endpoint.trim() : '';
      const result =
        endpoint.length > 2048
          ? ({ ok: false, code: 'invalid-endpoint' } as const)
          : await checkEndpointAddress(endpoint, {
              installMode: deps.installMode,
              ...(deps.resolve ? { resolve: deps.resolve } : {}),
            });
      // An unreachable but well-formed, allowed endpoint saves and fails its test (BR1.5).
      if (!result.ok && result.code === 'invalid-endpoint')
        field('endpoint', 'Use a well-formed http or https address.', 'invalid-endpoint');
      if (!result.ok && result.code === 'address-not-allowed')
        field('endpoint', 'Use a public HTTPS address.', 'address-not-allowed');
    }
    if (errors.length > before) return undefined;
    return {
      choice: { connection, provider, endpoint, model },
      ...(input.key ? { newKey: input.key } : {}),
    } satisfies CheckedChoice;
  }

  /** The stored key carries over only while the tier still points at the same place. */
  function keptCredential(checked: CheckedChoice, current: ChoiceRow | null | undefined) {
    if (checked.newKey || !current?.credentialId) return null;
    const c = checked.choice;
    const same =
      current.connection === c.connection &&
      current.provider === c.provider &&
      current.endpoint === c.endpoint;
    return same ? current.credentialId : null;
  }

  async function runTest(actor: Principal, config: ConfigRow) {
    const { status, result } = await testConnection(
      gateway,
      actor.organisationId,
      config,
      options.testTimeoutMs ?? TEST_TIMEOUT_MS,
    );
    await inOrg(actor, (trx) => recordTest(trx, status, result));
  }

  return {
    async read(actor: Principal): Promise<ModelSettingsView> {
      requireAdmin(actor);
      return viewOf(await inOrg(actor, (trx) => getConfig(trx)));
    },

    async save(actor: Principal, input: SaveInput): Promise<ConfiguredView> {
      requireAdmin(actor);
      const errors: FieldError[] = [];
      if (!input.main || typeof input.main !== 'object')
        errors.push({ field: 'main', message: 'The main model is required.' });
      const main = input.main ? await check('main', input.main, errors) : undefined;
      const light = input.light ? await check('light', input.light, errors) : undefined;
      if (errors.length > 0 || !main) throw new ProblemError('validation-failed', errors);
      if (!deps.keyring && (main.newKey || light?.newKey))
        throw new ProblemError('dependency-unavailable');

      const config = await inOrg(actor, async (trx) => {
        const current = await getConfig(trx);
        const resolveKey = async (checked: CheckedChoice, tier: Tier): Promise<ChoiceRow> => {
          const now = tier === 'main' ? current?.main : current?.light;
          if (!checked.newKey)
            return { ...checked.choice, credentialId: keptCredential(checked, now) };
          const id = randomUUID();
          if (!deps.keyring) throw new ProblemError('dependency-unavailable');
          const sealed = sealKey(deps.keyring, checked.newKey, {
            organisationId: actor.organisationId,
            credentialId: id,
          });
          await insertCredential(trx, { id, ...sealed, createdBy: actor.id });
          return { ...checked.choice, credentialId: id };
        };
        const rows = {
          main: await resolveKey(main, 'main'),
          light: light ? await resolveKey(light, 'light') : null,
        };
        const missing = (Object.entries(rows) as [Tier, ChoiceRow | null][]).filter(
          ([, c]) => c?.connection === 'provider' && !c.credentialId,
        );
        if (missing.length > 0)
          throw new ProblemError(
            'validation-failed',
            missing.map(([tier]) => ({ field: `${tier}.key`, message: 'A provider needs a key.' })),
          );
        await saveConfig(trx, { ...rows, updatedBy: actor.id });
        const saved = await getConfig(trx);
        if (!saved) throw new Error('model settings missing inside their own save');
        return saved;
      });
      log({
        msg: 'ai settings',
        action: 'saved',
        organisationId: actor.organisationId,
        actor: actor.id,
        at: new Date().toISOString(),
      });

      const limit = await hitLimit(deps.db, LIMITS.aiModelTest, actor.organisationId);
      if (limit.allowed) await runTest(actor, config);
      return viewOf(await inOrg(actor, (trx) => getConfig(trx))) as ConfiguredView;
    },

    async test(actor: Principal): Promise<ConfiguredView> {
      requireAdmin(actor);
      const config = await inOrg(actor, (trx) => getConfig(trx));
      if (!config) throw new ProblemError('not-found');
      const limit = await hitLimit(deps.db, LIMITS.aiModelTest, actor.organisationId);
      if (!limit.allowed) {
        const refused = new ProblemError('rate-limited');
        refused.retryAfter = limit.retryAfterSeconds;
        throw refused;
      }
      await runTest(actor, config);
      return viewOf(await inOrg(actor, (trx) => getConfig(trx))) as ConfiguredView;
    },

    async remove(actor: Principal): Promise<void> {
      requireAdmin(actor);
      await inOrg(actor, (trx) => removeConfig(trx));
      log({
        msg: 'ai settings',
        action: 'removed',
        organisationId: actor.organisationId,
        actor: actor.id,
        at: new Date().toISOString(),
      });
    },
  };
}

export type ModelSettings = ReturnType<typeof createModelSettings>;
