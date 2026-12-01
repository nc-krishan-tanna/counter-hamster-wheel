import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const eslint = new ESLint({ cwd: ROOT });

async function restricted(path: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath: `${ROOT}${path}` });
  return (result?.messages ?? []).filter((m) => m.ruleId === 'no-restricted-imports');
}

const writer =
  "import { KnowledgeGraphWriter } from '../knowledge-graph/index.ts';\nexport const w = KnowledgeGraphWriter;\n";
const reader =
  "import { KnowledgeGraphReader } from '../knowledge-graph/index.ts';\nexport const r = KnowledgeGraphReader;\n";

/** C7 boundary, NFR5.2: only the decide path writes approved knowledge. */
describe('knowledge-graph module boundary', () => {
  it.each(['api/src/routes/x.ts', 'api/src/mcp/x.ts', 'api/src/domain/read.ts', 'api/src/x.ts'])(
    'refuses KnowledgeGraphWriter in %s',
    async (path) => {
      expect(await restricted(path, writer)).toHaveLength(1);
    },
  );

  it('allows KnowledgeGraphWriter in the decide path', async () => {
    expect(await restricted('api/src/domain/decide.ts', writer)).toEqual([]);
  });

  it('allows KnowledgeGraphReader anywhere in api', async () => {
    expect(await restricted('api/src/domain/read.ts', reader)).toEqual([]);
  });

  it('refuses reaching past index.ts', async () => {
    const code = "import { x } from '../knowledge-graph/writer.ts';\nexport const y = x;\n";
    expect(await restricted('api/src/domain/decide.ts', code)).toHaveLength(1);
  });
});
