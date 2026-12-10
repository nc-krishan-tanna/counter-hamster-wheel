/**
 * The shared connector registry (BR1.1; C4 as changed by U8): the one list `api` and `worker`
 * load at start-up. Adding a kind of connection means adding its connector module here and
 * nothing else (U10 to U13 add Google, Microsoft, Slack and ChatGPT). `upload` is built in: U8
 * handles it itself, so it has no entry and is never checked against the contract.
 */
import { checkRegistry, type CheckResult } from './check.ts';
import type { Connector } from './contract.ts';
import { createChatGptConnector } from './chatgpt/index.ts';
import { createGoogleConnector } from './google/index.ts';
import { createMicrosoftConnector } from './microsoft/index.ts';
import { createSlackConnector } from './slack/index.ts';
import { createTestFixtureConnector } from './test-fixture/index.ts';

export const BUILT_IN_KINDS: readonly string[] = ['upload'];

/** Production connectors: U10 Google Workspace, U11 Microsoft 365, U12 Slack, U13 ChatGPT. */
const PRODUCTION: readonly (() => Connector)[] = [
  createGoogleConnector,
  createMicrosoftConnector,
  createSlackConnector,
  createChatGptConnector,
];

/** The entries before checking; `test-fixture` only with the install's test flag (functional spec). */
export function registryEntries(o: { testFlag: boolean }): Connector[] {
  return [
    ...PRODUCTION.map((make) => make()),
    ...(o.testFlag ? [createTestFixtureConnector()] : []),
  ];
}

/** The checked registry: what may run, and what was refused with its reason. */
export function loadRegistry(o: { testFlag: boolean }): CheckResult {
  return checkRegistry(registryEntries(o));
}
