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
    '!**/*/index.ts',
  ],
  message:
    'Import identity, tenancy, settings, ai-gateway, notifications and freshness only through their index.ts (C7).',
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
