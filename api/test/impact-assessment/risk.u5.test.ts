import { describe, expect, it } from 'vitest';
import { DEFAULT_RISK_SETTINGS } from '../../src/impact-assessment/repo.ts';
import { assessRisk, type RiskInput } from '../../src/impact-assessment/risk.ts';

const ACTIVE = new Set([
  'business-rule-or-policy',
  'process',
  'glossary-term',
  'person',
  'team',
  'system',
  'decision',
  'context',
]);

const input = (over: Partial<RiskInput> = {}): RiskInput => ({
  affectedCount: 0,
  changed: [{ action: 'update', type: 'process', ownApprovalRule: false, liveLinks: 0 }],
  contradictedTypes: [],
  settings: { ...DEFAULT_RISK_SETTINGS },
  activeTypes: ACTIVE,
  leftOut: 0,
  ...over,
});

/** BR3.1 to BR3.4, AC2.9.2, AC2.10.1: the fixed, readable risk rules. */
describe('risk level', () => {
  it('is Low with no reason when no rule applies', () => {
    expect(assessRisk(input({ affectedCount: 4 }))).toEqual({ riskLevel: 'low', reasons: [] });
  });

  it('BR3.2: 5 and 15 affected items give Medium and High with the defaults', () => {
    const medium = assessRisk(input({ affectedCount: 5 }));
    expect(medium.riskLevel).toBe('medium');
    expect(medium.reasons).toEqual([
      '5 items are affected, at or above the medium threshold of 5.',
    ]);
    const high = assessRisk(input({ affectedCount: 15 }));
    expect(high).toEqual({
      riskLevel: 'high',
      reasons: ['15 items are affected, at or above the high threshold of 15.'],
    });
  });

  it('BR3.2: custom thresholds move the levels', () => {
    const settings = { ...DEFAULT_RISK_SETTINGS, mediumAffectedCount: 2, highAffectedCount: 3 };
    expect(assessRisk(input({ affectedCount: 2, settings })).riskLevel).toBe('medium');
    expect(assessRisk(input({ affectedCount: 3, settings })).riskLevel).toBe('high');
    const raised = { ...DEFAULT_RISK_SETTINGS, mediumAffectedCount: 10, highAffectedCount: 40 };
    expect(assessRisk(input({ affectedCount: 15, settings: raised })).riskLevel).toBe('medium');
  });

  it('BR3.3: changing an item of a medium type gives Medium', () => {
    expect(
      assessRisk(
        input({
          changed: [{ action: 'update', type: 'decision', ownApprovalRule: false, liveLinks: 0 }],
        }),
      ),
    ).toEqual({ riskLevel: 'medium', reasons: ['An item of type decision is changed.'] });
  });

  it('BR3.3: archiving an item that has live links gives Medium', () => {
    expect(
      assessRisk(
        input({
          changed: [{ action: 'archive', type: 'process', ownApprovalRule: false, liveLinks: 3 }],
        }),
      ),
    ).toEqual({ riskLevel: 'medium', reasons: ['An item with 3 live links is archived.'] });
    expect(
      assessRisk(
        input({
          changed: [{ action: 'archive', type: 'process', ownApprovalRule: false, liveLinks: 0 }],
        }),
      ).riskLevel,
    ).toBe('low');
  });

  it('BR3.3: a context with its own approval rule gives High; one with an inherited rule does not', () => {
    const own = assessRisk(
      input({
        changed: [{ action: 'update', type: 'context', ownApprovalRule: true, liveLinks: 0 }],
      }),
    );
    expect(own).toEqual({
      riskLevel: 'high',
      reasons: ['A context with its own approval rule is changed.'],
    });
    const inherited = assessRisk(
      input({
        changed: [{ action: 'update', type: 'context', ownApprovalRule: false, liveLinks: 0 }],
      }),
    );
    expect(inherited.riskLevel).toBe('medium');
  });

  it('BR3.4: any contradiction gives at least Medium, even with settings that would give Low', () => {
    const settings = {
      mediumAffectedCount: 1000,
      highAffectedCount: 2000,
      mediumTypes: [],
      highContradictionTypes: [],
    };
    expect(assessRisk(input({ settings, contradictedTypes: ['business-rule-or-policy'] }))).toEqual(
      { riskLevel: 'medium', reasons: ['The change contradicts 1 approved item.'] },
    );
  });

  it("BR3.4, AC2.10.1: High when a contradicted item's type is in highContradictionTypes", () => {
    expect(
      assessRisk(input({ contradictedTypes: ['process', 'business-rule-or-policy'] })),
    ).toEqual({
      riskLevel: 'high',
      reasons: ['The change contradicts 2 approved items, including a business-rule-or-policy.'],
    });
  });

  it('ignores a type in the settings that has since been retired', () => {
    const active = new Set([...ACTIVE].filter((t) => t !== 'decision'));
    const changed = [
      { action: 'update' as const, type: 'decision', ownApprovalRule: false, liveLinks: 0 },
    ];
    expect(assessRisk(input({ changed, activeTypes: active })).riskLevel).toBe('low');
    expect(
      assessRisk(input({ contradictedTypes: ['decision'], activeTypes: active })).riskLevel,
    ).toBe('medium');
  });

  it('AC2.9.2: one plain-language reason per rule that applied, the highest level winning', () => {
    const r = assessRisk(
      input({
        affectedCount: 6,
        changed: [
          { action: 'update', type: 'decision', ownApprovalRule: false, liveLinks: 0 },
          {
            action: 'update',
            type: 'business-rule-or-policy',
            ownApprovalRule: false,
            liveLinks: 0,
          },
          { action: 'archive', type: 'process', ownApprovalRule: false, liveLinks: 2 },
        ],
        contradictedTypes: ['decision'],
      }),
    );
    expect(r).toEqual({
      riskLevel: 'high',
      reasons: [
        '6 items are affected, at or above the medium threshold of 5.',
        'An item of type decision or business-rule-or-policy is changed.',
        'The change contradicts 1 approved item, including a decision.',
      ],
    });
  });

  it('adds a reason with the count when candidates were left out', () => {
    expect(assessRisk(input({ leftOut: 12 }))).toEqual({
      riskLevel: 'low',
      reasons: ['12 items were not checked for contradictions (at most 50 are checked).'],
    });
  });
});
