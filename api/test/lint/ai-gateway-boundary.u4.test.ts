import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const eslint = new ESLint({ cwd: ROOT });

async function restricted(path: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath: `${ROOT}${path}` });
  return (result?.messages ?? []).filter((m) => m.ruleId === 'no-restricted-imports');
}

/** C7 (security design, Module and boundary): other modules import the gateway's index only. */
describe('AI gateway module boundary', () => {
  it('refuses an internal gateway file from another module', async () => {
    for (const path of ['api/src/domain/fixture.ts', 'api/src/routes/fixture.ts'])
      expect(
        await restricted(
          path,
          "import { getConfig } from '../ai-gateway/repo.ts';\nexport const x = getConfig;\n",
        ),
      ).toHaveLength(1);
  });

  it("allows the gateway's index, and the gateway's own files inside it", async () => {
    expect(
      await restricted(
        'api/src/domain/fixture.ts',
        "import { createAiGateway } from '../ai-gateway/index.ts';\nexport const x = createAiGateway;\n",
      ),
    ).toEqual([]);
    expect(
      await restricted(
        'api/src/ai-gateway/fixture.ts',
        "import { getConfig } from './repo.ts';\nexport const x = getConfig;\n",
      ),
    ).toEqual([]);
  });
});
