import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { fingerprint, normalise } from '../../src/extraction/fingerprint.ts';
import {
  confidenceRule,
  cutExcerpt,
  exactMatch,
  idempotencyKey,
  ownerFor,
  pickSame,
  reRaiseDue,
  strengthBoost,
  type SameCandidate,
} from '../../src/extraction/rules.ts';

const at = (s: number) => new Date(Date.UTC(2026, 11, 10, 10, 0, s));

/** U9 plan Step 12: the decision rules (BR3.1, BR4.2, BR5.1 to BR5.3, BR6.2, BR6.3, BR6.5, BR6.6, BR7.2; PD3). */
describe('extraction rules', () => {
  describe('fingerprint (BR4.2)', () => {
    it('normalises with NFKC, lower case and one space for each run of punctuation and white space', () => {
      expect(normalise('  Refunds ＯＶＥＲ £100 need — two approvals!! ')).toBe(
        'refunds over 100 need two approvals',
      );
      expect(normalise('ﬁle   the\tclaim,within 7 days.')).toBe('file the claim within 7 days');
    });

    it('is the SHA-256 hex of the normalised text, equal for wordings that differ only in form', () => {
      const a = fingerprint('Refunds over 100 need two approvals.');
      expect(a).toBe(
        createHash('sha256').update('refunds over 100 need two approvals').digest('hex'),
      );
      expect(fingerprint('REFUNDS over 100 — need two approvals')).toBe(a);
      expect(fingerprint('Refunds over 200 need two approvals')).not.toBe(a);
    });
  });

  describe('exact match shortcut (PD3)', () => {
    it('finds an item already sighted, or a waiting or rejected proposal, without a model call', () => {
      expect(
        exactMatch([
          { outcome: 'sighted-item', targetItemId: 'i1', proposalId: null, proposalStatus: null },
        ]),
      ).toEqual({ kind: 'item', itemId: 'i1' });
      expect(
        exactMatch([
          { outcome: 'proposed', targetItemId: null, proposalId: 'p1', proposalStatus: 'rejected' },
          { outcome: 'proposed', targetItemId: null, proposalId: 'p2', proposalStatus: 'open' },
        ]),
      ).toEqual({ kind: 'proposal', proposalId: 'p2' });
      expect(
        exactMatch([
          {
            outcome: 'proposed',
            targetItemId: null,
            proposalId: 'p1',
            proposalStatus: 'withdrawn',
          },
        ]),
      ).toBeUndefined();
    });

    it('treats an approved proposal as its item', () => {
      expect(
        exactMatch([
          {
            outcome: 'proposed',
            targetItemId: null,
            proposalId: 'p1',
            proposalStatus: 'approved',
            proposalItemId: 'i9',
          },
        ]),
      ).toEqual({ kind: 'item', itemId: 'i9' });
    });
  });

  describe('which nearby proposal is the same (BR4.2)', () => {
    const c = (proposalId: string, status: SameCandidate['status'], s: number): SameCandidate => ({
      proposalId,
      status,
      updatedAt: at(s),
    });

    it('prefers a waiting proposal over any rejected one', () => {
      expect(pickSame([c('r1', 'rejected', 9), c('o1', 'changes-requested', 1)])).toBe('o1');
    });

    it('uses the most recently rejected when only rejected ones match', () => {
      expect(pickSame([c('r1', 'rejected', 1), c('r2', 'rejected', 5)])).toBe('r2');
    });

    it('answers undefined when none matches', () => {
      expect(pickSame([])).toBeUndefined();
      expect(pickSame([c('a', 'approved', 1)])).toBeUndefined();
    });
  });

  describe('confidence (BR3.1, BR6.6)', () => {
    it('raises high, raises medium marked unsure, drops low', () => {
      expect(confidenceRule('high')).toEqual({ raise: true, unsure: false });
      expect(confidenceRule('medium')).toEqual({ raise: true, unsure: true });
      expect(confidenceRule('low')).toEqual({ raise: false, unsure: false });
    });
  });

  it('re-raises a rejected change at 2 distinct after-rejection sources (BR5.3)', () => {
    expect(reRaiseDue(1)).toBe(false);
    expect(reRaiseDue(2)).toBe(true);
  });

  describe('owner of a new item (BR6.5)', () => {
    const members = [
      { userId: 'u1', email: 'Pat.Smith@acme.example', emailVerified: true, active: true },
      { userId: 'u2', email: 'lee@acme.example', emailVerified: false, active: true },
      { userId: 'u3', email: 'kim@acme.example', emailVerified: true, active: false },
    ];

    it('is the author when they match an active member by verified email, case-insensitive', () => {
      expect(ownerFor('pat.smith@ACME.example', members)).toBe('u1');
    });

    it('is no one for an unverified, inactive, unknown or missing author', () => {
      expect(ownerFor('lee@acme.example', members)).toBeUndefined();
      expect(ownerFor('kim@acme.example', members)).toBeUndefined();
      expect(ownerFor('Pat Smith', members)).toBeUndefined();
      expect(ownerFor(null, members)).toBeUndefined();
    });
  });

  describe('excerpt (BR6.2)', () => {
    it('keeps a short passage whole', () => {
      expect(cutExcerpt('  Two approvals over 1000.  ')).toBe('Two approvals over 1000.');
    });

    it('cuts at a word boundary to at most 1,000 characters', () => {
      const long = `${'word '.repeat(300)}end`;
      const cut = cutExcerpt(long);
      expect(cut.length).toBeLessThanOrEqual(1000);
      expect(cut.endsWith('word')).toBe(true);
    });

    it('cuts a single long word hard at 1,000', () => {
      expect(cutExcerpt('x'.repeat(1500))).toHaveLength(1000);
    });
  });

  it('keys a proposal by document, version and statement (BR6.3)', () => {
    expect(idempotencyKey('d1', 'h1', 'f1')).toBe('d1:h1:f1');
  });

  it('boosts by 1 + 0.1·ln(1 + N), capped at 1.3 (BR7.2)', () => {
    expect(strengthBoost(0)).toBe(1);
    expect(strengthBoost(1)).toBeCloseTo(1 + 0.1 * Math.log(2), 10);
    expect(strengthBoost(10_000)).toBe(1.3);
  });
});
