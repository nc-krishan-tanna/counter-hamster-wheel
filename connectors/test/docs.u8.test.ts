import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ERROR_CODES, OPERATIONS, documentFields, manifestFields } from '../src/contract.ts';
import { DOCS_PATH, generateContractDocs } from '../src/docs.ts';

/** BR1.3, AC1.8.3: the contract documentation is generated from the contract definition. */
describe('connector contract documentation', () => {
  const docs = generateContractDocs();

  it('lists every operation with when it is required and its time limit', () => {
    for (const op of OPERATIONS) {
      expect(docs).toContain(`\`${op.name}\``);
      expect(docs).toContain(op.description);
    }
    expect(docs).toMatch(/`listChanges`.*\| 60 s/);
  });

  it('lists every manifest and document field, and every error code', () => {
    for (const field of [...manifestFields(), ...documentFields()]) {
      expect(docs).toContain(`\`${field.name}\``);
      expect(docs).toContain(field.description);
    }
    for (const [code, meaning] of Object.entries(ERROR_CODES)) {
      expect(docs).toContain(`\`${code}\``);
      expect(docs).toContain(meaning);
    }
  });

  it('matches the committed page, so CI fails when they differ', () => {
    expect(readFileSync(DOCS_PATH, 'utf8')).toBe(docs);
  });
});
