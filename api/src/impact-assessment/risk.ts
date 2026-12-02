/**
 * The risk level (BR3.1 to BR3.4; AC2.9.2): a pure function of the affected count, the changed
 * items, the contradicted items' types and the organisation's settings. It starts at Low; each rule
 * that applies raises it and adds one plain-language reason; the highest level wins. A type named
 * in the settings that has since been retired is ignored.
 */
import type { RiskSettingsValues } from './repo.ts';
import { LIMITS, RISK_LEVELS, type ChangeAction, type RiskLevel } from './types.ts';

export interface ChangedForRisk {
  action: ChangeAction;
  type: string;
  /** The changed item carries its own approval rule (an inherited one does not count). */
  ownApprovalRule: boolean;
  liveLinks: number;
}

export interface RiskInput {
  /** Directly affected plus one link further. */
  affectedCount: number;
  changed: ChangedForRisk[];
  /** The type of each contradicted item. */
  contradictedTypes: string[];
  settings: RiskSettingsValues;
  activeTypes: ReadonlySet<string>;
  /** Candidates not sent to the model (BR2.5). */
  leftOut: number;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function assessRisk(input: RiskInput): { riskLevel: RiskLevel; reasons: string[] } {
  let level = 0;
  const reasons: string[] = [];
  const raise = (to: RiskLevel, reason: string) => {
    level = Math.max(level, RISK_LEVELS.indexOf(to));
    reasons.push(reason);
  };
  const s = input.settings;
  const mediumTypes = new Set(s.mediumTypes.filter((t) => input.activeTypes.has(t)));
  const highTypes = new Set(s.highContradictionTypes.filter((t) => input.activeTypes.has(t)));

  // BR3.2
  const n = input.affectedCount;
  if (n >= s.highAffectedCount)
    raise(
      'high',
      `${n} items are affected, at or above the high threshold of ${s.highAffectedCount}.`,
    );
  else if (n >= s.mediumAffectedCount)
    raise(
      'medium',
      `${n} items are affected, at or above the medium threshold of ${s.mediumAffectedCount}.`,
    );

  // BR3.3
  const typed = [...new Set(input.changed.map((c) => c.type).filter((t) => mediumTypes.has(t)))];
  const archived = input.changed.find((c) => c.action === 'archive' && c.liveLinks > 0);
  if (input.changed.some((c) => c.type === 'context' && c.ownApprovalRule))
    raise('high', 'A context with its own approval rule is changed.');
  else if (typed.length > 0) raise('medium', `An item of type ${typed.join(' or ')} is changed.`);
  else if (archived)
    raise(
      'medium',
      `An item with ${plural(archived.liveLinks, 'live link', 'live links')} is archived.`,
    );

  // BR3.4: no setting can lower this.
  const k = input.contradictedTypes.length;
  if (k > 0) {
    const contradicts = `The change contradicts ${plural(k, 'approved item', 'approved items')}`;
    const high = input.contradictedTypes.find((t) => highTypes.has(t));
    if (high) raise('high', `${contradicts}, including a ${high}.`);
    else raise('medium', `${contradicts}.`);
  }

  if (input.leftOut > 0)
    reasons.push(
      `${plural(input.leftOut, 'item was', 'items were')} not checked for contradictions (at most ${LIMITS.candidates} are checked).`,
    );

  return { riskLevel: RISK_LEVELS[level] ?? 'low', reasons };
}
