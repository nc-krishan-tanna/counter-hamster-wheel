import { describe, expect, it } from 'vitest';
import { collectFromRepo, findMissing } from '../check-isolation.ts';

/** NFR14.2, NFR14.3 (U4): the five gateway routes and its two tables need isolation tests. */
describe('isolation check: AI gateway', () => {
  it('reports a table with no isolation test', () => {
    expect(
      findMissing({ routes: [], tools: [], tables: ['ai_model_configs'], testNames: [] }),
    ).toEqual(['isolation: table ai_model_configs']);
  });

  it("lists U4's routes and tables from the repository, all covered", async () => {
    const found = await collectFromRepo();
    expect(found.routes).toEqual(
      expect.arrayContaining([
        'GET /v1/settings/ai-model',
        'PUT /v1/settings/ai-model',
        'DELETE /v1/settings/ai-model',
        'POST /v1/settings/ai-model/test',
        'POST /internal/ai/complete',
      ]),
    );
    expect(found.tables).toEqual(
      expect.arrayContaining(['ai_model_configs', 'ai_provider_credentials']),
    );
    expect(findMissing(found)).toEqual([]);
  });
});
