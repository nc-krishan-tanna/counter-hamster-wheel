import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

/**
 * C7 module boundaries for U2's modules: other code imports `identity`, `tenancy` and `settings`
 * only through their `index.ts`. Shared by the general api block and the routes block below,
 * because a later block's `no-restricted-imports` replaces an earlier one for the same file.
 */
const moduleIndexOnly = {
  group: [
    '**/identity/*',
    '**/tenancy/*',
    '**/settings/*',
    '**/ai-gateway/*',
    // U7 (C7): freshness reaches notifications, and everyone else reaches both, through index.ts.
    '**/notifications/*',
    '**/freshness/*',
    // U8 (C7): ingestion is reached through its index.ts, and reaches notifications through theirs.
    '**/ingestion/*',
    '!**/*/index.ts',
  ],
  message:
    'Import identity, tenancy, settings, ai-gateway, notifications, freshness and ingestion only through their index.ts (C7).',
};
/**
 * U8 BR1.4 (security design, Connectors): a connector never touches the database, the API, the
 * keyring or a logger, and makes network calls only through the `fetch` in its call context.
 */
const connectorForbidden = {
  patterns: [
    {
      group: ['@ce/db', '@ce/db/*', 'pg', 'pg-boss', 'kysely', '@ce/api', '@ce/api/*'],
      message: 'Connectors never reach the database, the API or the keyring (BR1.4).',
    },
    {
      group: ['pino', 'winston', '**/log', '**/log.ts', '**/logger', '**/logger.ts'],
      message: 'Connectors never log; U8 logs ids and codes for them (BR1.4, NFR6.1).',
    },
  ],
};
/** U8 BR7.4: the worker's ingestion code reaches U8's rows only through api's internal routes. */
const workerIngestionForbidden = {
  patterns: [
    {
      // The keyring is allowed: the worker opens connection credentials itself (security design).
      regex: '^(@ce/db(?!/ai-key-seal$)(/.*)?|pg|kysely)$',
      message:
        "The worker's ingestion code uses api's internal routes, never the database (BR7.4).",
    },
  ],
};
/** U3 (C7): the knowledge graph is imported only through its index.ts. */
const knowledgeGraphIndexOnly = {
  group: ['**/knowledge-graph/*', '!**/knowledge-graph/index.ts'],
  message: 'Import the knowledge graph only through api/src/knowledge-graph/index.ts (C7).',
};
/** U3 NFR5.2: only U6's decide path (U1's api/src/domain/decide.ts until U6) may write. */
const knowledgeGraphWriterOnlyFromDecide = {
  group: ['**/knowledge-graph', '**/knowledge-graph/index.ts'],
  importNames: ['KnowledgeGraphWriter'],
  message: 'KnowledgeGraphWriter is for the decide path only (C7, NFR5.2).',
};
/** NFR14.2: the ce_system pool is importable only inside api/src/tenancy/. */
const systemPoolInTenancyOnly = {
  group: ['**/tenancy/system-db*'],
  message: 'The ce_system connection is used only inside api/src/tenancy (NFR14.2).',
};

export default defineConfig(
  { ignores: ['**/node_modules/', '**/dist/', 'coverage/', 'aidlc/', '.claude/'] },
  tseslint.configs.strict,
  prettier,
  {
    // NFR5.8: every SQL statement is parameterised; string-built SQL only in migrations.
    files: ['**/*.{ts,tsx}'],
    ignores: ['db/src/migrations/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[object.name='sql'][property.name=/^(raw|lit)$/]",
          message: 'sql.raw and sql.lit are allowed only in db/src/migrations (NFR5.8).',
        },
      ],
    },
  },
  {
    // Tests assert on fixtures they created themselves.
    files: ['**/test/**/*.{ts,tsx}', 'test/**/*.ts', 'e2e/**/*.ts'],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
  {
    // U2 module boundaries (C7, NFR14.2) for everything in api/src outside those modules.
    files: ['api/src/**/*.ts'],
    ignores: [
      'api/src/identity/**',
      'api/src/tenancy/**',
      'api/src/settings/**',
      'api/src/knowledge-graph/**',
      'api/src/ai-gateway/**',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            moduleIndexOnly,
            systemPoolInTenancyOnly,
            knowledgeGraphIndexOnly,
            knowledgeGraphWriterOnlyFromDecide,
          ],
        },
      ],
    },
  },
  {
    // The one writer of approved knowledge until U6 (C7, NFR5.2); U7's confirmation uses only
    // `recordConfirmation` (U3 BR3.2 put confirmation on the writer).
    files: ['api/src/domain/decide.ts', 'api/src/freshness/confirm.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [moduleIndexOnly, systemPoolInTenancyOnly, knowledgeGraphIndexOnly] },
      ],
    },
  },
  {
    // Inside the knowledge graph: U2's modules through their index, no system pool.
    files: ['api/src/knowledge-graph/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [moduleIndexOnly, systemPoolInTenancyOnly] }],
    },
  },
  {
    // Inside identity and settings: the system pool stays in tenancy.
    files: ['api/src/identity/**/*.ts', 'api/src/settings/**/*.ts', 'api/src/ai-gateway/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [systemPoolInTenancyOnly] }],
    },
  },
  {
    // U16 SD3: every reply goes through the ReplyTarget router in chatbot/src/reply/index.ts, so
    // nothing else may import the platform post functions. The chatbot also never touches storage.
    files: ['chatbot/src/**/*.ts'],
    ignores: ['chatbot/src/reply/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/reply/slack.ts', '**/reply/teams.ts', './slack.ts', './teams.ts'],
              message: 'Post only through reply/index.ts (U16 SD3).',
            },
            {
              group: ['@ce/db', '@ce/db/*', 'pg', 'pg-boss'],
              message: 'The chatbot holds no storage (U16 SD1).',
            },
          ],
        },
      ],
    },
  },
  {
    // U8 BR1.4 (security design, Connectors): storage, API, keyring and logger imports, and the
    // global fetch, are refused in connector code. Tests drive connectors and may do more.
    files: ['connectors/src/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', connectorForbidden],
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'Use the fetch in the call context (NFR5.9).' },
      ],
    },
  },
  {
    // U10 NFR5.15 (security design, Outbound calls): Google calls go through ctx.fetch only, and
    // jose is used only to sign the token assertion. Repeats U8's ban: a later
    // `no-restricted-imports` replaces the earlier one for the same file.
    files: ['connectors/src/google/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'Use the fetch in the call context (NFR5.15).' },
        { name: 'XMLHttpRequest', message: 'Google calls go through ctx.fetch only (NFR5.15).' },
        { name: 'WebSocket', message: 'Google calls go through ctx.fetch only (NFR5.15).' },
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'jose',
              allowImportNames: ['SignJWT', 'importPKCS8'],
              message: 'Only SignJWT and importPKCS8 are used from jose (NFR5.15).',
            },
          ],
          patterns: [
            ...connectorForbidden.patterns,
            { group: ['jose/*'], message: 'Import jose by name (NFR5.15).' },
            {
              group: [
                'node:http',
                'node:https',
                'node:net',
                'node:tls',
                'node:dgram',
                'http',
                'https',
                'net',
                'tls',
                'dgram',
                'undici',
              ],
              message: 'Google calls go through ctx.fetch only (C4, NFR5.15).',
            },
          ],
        },
      ],
    },
  },
  {
    // U11 NFR5.22 (security design, Outbound calls): Microsoft calls go through ctx.fetch only.
    // Repeats U8's ban: a later `no-restricted-imports` replaces the earlier one for the same file.
    files: ['connectors/src/microsoft/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'Use the fetch in the call context (NFR5.22).' },
        { name: 'XMLHttpRequest', message: 'Microsoft calls go through ctx.fetch only (NFR5.22).' },
        { name: 'WebSocket', message: 'Microsoft calls go through ctx.fetch only (NFR5.22).' },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...connectorForbidden.patterns,
            {
              group: [
                'node:http',
                'node:https',
                'node:net',
                'node:tls',
                'node:dgram',
                'http',
                'https',
                'net',
                'tls',
                'dgram',
                'undici',
                'axios',
              ],
              message: 'Microsoft calls go through ctx.fetch only (C4, NFR5.22).',
            },
          ],
        },
      ],
    },
  },
  {
    // U12 NFR5.29: the Slack connector reaches Slack only through ctx.fetch, never an SDK.
    files: ['connectors/src/slack/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'Use the fetch in the call context (NFR5.29).' },
        { name: 'XMLHttpRequest', message: 'Slack calls go through ctx.fetch only (NFR5.29).' },
        { name: 'WebSocket', message: 'Slack calls go through ctx.fetch only (NFR5.29).' },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...connectorForbidden.patterns,
            {
              group: [
                'node:http',
                'node:https',
                'node:net',
                'node:tls',
                'node:dgram',
                'http',
                'https',
                'net',
                'tls',
                'dgram',
                'undici',
                '@slack/*',
              ],
              message: 'Slack calls go through ctx.fetch only (C4, NFR5.29).',
            },
          ],
        },
      ],
    },
  },
  {
    // U13 NFR5.33, BR7.2: the ChatGPT connector makes no network call of its own (only ctx.fetch,
    // never the openai SDK) and never touches the file system: an export is read through its
    // reader as data only. Repeats U8's ban: a later `no-restricted-imports` replaces the earlier.
    files: ['connectors/src/chatgpt/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'Use the fetch in the call context (NFR5.33).' },
        { name: 'XMLHttpRequest', message: 'ChatGPT calls go through ctx.fetch only (NFR5.33).' },
        { name: 'WebSocket', message: 'ChatGPT calls go through ctx.fetch only (NFR5.33).' },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...connectorForbidden.patterns,
            {
              group: [
                'node:http',
                'node:https',
                'node:net',
                'node:tls',
                'node:dgram',
                'http',
                'https',
                'net',
                'tls',
                'dgram',
                'undici',
                'openai',
                'openai/*',
              ],
              message: 'ChatGPT calls go through ctx.fetch only (C4, NFR5.33).',
            },
            {
              group: ['node:fs', 'node:fs/*', 'fs', 'fs/*'],
              message: 'An export is read through its reader only, never from disk (BR7.2).',
            },
          ],
        },
      ],
    },
  },
  {
    // U19 NFR6.2: the page writes nothing to the console except through its one logger, which
    // logs a problem code and request id only.
    files: ['web/src/**/*.{ts,tsx}'],
    ignores: ['web/src/lib/log.ts'],
    rules: { 'no-console': 'error' },
  },
  {
    // U8 BR7.4: no database imports in the worker's ingestion code.
    files: ['worker/src/ingestion/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', workerIngestionForbidden] },
  },
  {
    // C7 module boundary: routes and MCP tools reach the database only through withOrganisation.
    files: ['api/src/routes/**/*.ts', 'api/src/mcp/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            moduleIndexOnly,
            systemPoolInTenancyOnly,
            knowledgeGraphIndexOnly,
            knowledgeGraphWriterOnlyFromDecide,
            {
              // Type imports too (R-02): a route never names a Db or a Kysely handle.
              group: ['**/db/pool*', 'pg', 'pg-boss', 'kysely'],
              message:
                'Use ctx.knowledge (domain operations run inside withOrganisation), never the raw pool.',
            },
          ],
        },
      ],
    },
  },
);
