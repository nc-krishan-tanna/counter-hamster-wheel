import { describe, expect, it } from 'vitest';
import { BUILT_IN_KINDS, loadRegistry, registryEntries } from '../src/registry.ts';
import { TEST_FIXTURE_KIND } from '../src/test-fixture/index.ts';

/** BR1.1: one shared registry for api and worker; the test kind only with the test flag. */
describe('connector registry', () => {
  it('lists test-fixture only when the test flag is set', () => {
    const kinds = (testFlag: boolean) =>
      registryEntries({ testFlag }).map((c) => c.manifest.kindId);
    expect(kinds(false)).not.toContain(TEST_FIXTURE_KIND);
    expect(kinds(true)).toContain(TEST_FIXTURE_KIND);
  });

  it('passes every listed entry through the contract check', () => {
    const loaded = loadRegistry({ testFlag: true });
    expect(loaded.refused).toEqual([]);
    expect(loaded.available.map((c) => c.manifest.kindId)).toContain(TEST_FIXTURE_KIND);
  });

  it('never lists a built-in kind: upload is handled by U8 itself', () => {
    expect(BUILT_IN_KINDS).toEqual(['upload']);
    for (const testFlag of [true, false])
      expect(
        registryEntries({ testFlag }).some((c) => BUILT_IN_KINDS.includes(c.manifest.kindId)),
      ).toBe(false);
  });
});
