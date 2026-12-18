import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

/** A node-environment project whose integration tests share one PostgreSQL container per run. */
const nodeProject = (name: string, include: string[]) => ({
  test: {
    name,
    include,
    environment: 'node' as const,
    globalSetup: ['test/postgres.ts'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});

export default defineConfig({
  test: {
    projects: [
      nodeProject('db', ['db/test/**/*.test.ts']),
      nodeProject('api', ['api/test/**/*.test.ts']),
      nodeProject('worker', ['worker/test/**/*.test.ts']),
      nodeProject('scripts', ['scripts/test/**/*.test.ts']),
      // U8: the connector contract package needs no database.
      {
        test: {
          name: 'connectors',
          include: ['connectors/test/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        plugins: [react()],
        test: {
          name: 'web',
          include: ['web/test/**/*.test.tsx'],
          environment: 'jsdom',
          setupFiles: ['web/test/setup.ts'],
        },
      },
      // U16: the chatbot keeps no database; its tests use stand-in api and platform servers.
      {
        test: {
          name: 'chatbot',
          include: ['chatbot/test/**/*.test.ts'],
          environment: 'node',
          testTimeout: 30_000,
        },
      },
      // U3 load tests run only when a load file is named (`npx vitest run test/load/u3.load.ts`;
      // CI job load-u3), never with the full suite.
      ...(process.argv.some((a) => a.endsWith('.load.ts'))
        ? [nodeProject('load', ['test/load/**/*.load.ts'])]
        : []),
      // The W7 end-to-end check runs only against a running stack (unit-test-instructions.md).
      // One file at a time: the files share the seeded accounts, and W9 deactivates the
      // contributor (ending its sessions) while others use it.
      ...(process.env.E2E_BASE_HOSTS
        ? [
            {
              test: {
                name: 'e2e',
                include: ['e2e/**/*.test.ts'],
                testTimeout: 120_000,
                fileParallelism: false,
              },
            },
          ]
        : []),
    ],
    coverage: {
      enabled: true,
      provider: 'v8',
      include: [
        'db/src/**',
        'connectors/src/**',
        'api/src/**',
        'worker/src/**',
        'chatbot/src/**',
        'web/src/**',
      ],
      // NFR11.2 / team Testing Contract: at least 80% lines overall and in each of api, worker,
      // web and (U10) connectors. The floor is set here and never lowered.
      thresholds: {
        lines: 80,
        'connectors/src/**': { lines: 80 },
        'api/src/**': { lines: 80 },
        'worker/src/**': { lines: 80 },
        'chatbot/src/**': { lines: 80 },
        'web/src/**': { lines: 80 },
      },
    },
  },
});
