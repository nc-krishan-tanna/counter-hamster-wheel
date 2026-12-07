/**
 * OrgSettings (W9; BR5.1 to BR5.7): presets fill the settings they imply, a brand colour must
 * keep 4.5:1 contrast against both theme backgrounds, and every change is recorded with it.
 */
import type { Principal } from '../access/principal.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import type { ServiceDeps } from '../deps.ts';
import { ProblemError } from '../domain/errors.ts';
import { purgeRawContent } from '../ingestion/index.ts';
import {
  getSettings,
  insertActivity,
  updateSettings,
  type Settings,
  type SettingsPatch,
} from './repo.ts';

/** The web app's theme backgrounds (U19 design tokens; light and dark). */
export const THEME_BACKGROUNDS = { light: '#ffffff', dark: '#121212' } as const;
export const MIN_CONTRAST = 4.5;

/** BR5.1: what each preset sets; "none" keeps the current settings. */
const PRESETS: Record<string, SettingsPatch> = {
  gdpr: {
    sensitiveContentPolicy: 'keep-raw-admin-only',
    rawContentRetentionDays: 90,
    personalDataRequests: true,
  },
  'uk-gdpr': {
    sensitiveContentPolicy: 'keep-raw-admin-only',
    rawContentRetentionDays: 90,
    personalDataRequests: true,
  },
};

const channel = (hex: string, at: number) => {
  const c = parseInt(hex.slice(at, at + 2), 16) / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string) =>
  0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);

/** WCAG 2 contrast ratio of two `#rrggbb` colours. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a.toLowerCase()), luminance(b.toLowerCase())].sort(
    (x, y) => y - x,
  ) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Members see branding and the review period only; Admins see everything (BR5.7). */
export async function readSettings(d: ServiceDeps, principal: Principal) {
  const s = await withOrganisation(d.db, principal.organisationId, (trx) => getSettings(trx));
  if (principal.role === 'Admin') return s;
  return {
    logoRef: s.logoRef,
    primaryColour: s.primaryColour,
    defaultReviewPeriodDays: s.defaultReviewPeriodDays,
  };
}

export async function saveSettings(
  d: ServiceDeps,
  actor: Principal,
  body: SettingsPatch & { existingRawContent?: 'delete' | 'keep' },
): Promise<Settings> {
  if (actor.role !== 'Admin') throw new ProblemError('forbidden');
  const { existingRawContent, ...patch } = body;
  const colour = patch.primaryColour?.toLowerCase();
  if (colour) {
    if (!/^#[0-9a-f]{6}$/.test(colour))
      throw new ProblemError('validation-failed', [
        { field: 'primaryColour', message: 'Use #rrggbb.' },
      ]);
    for (const [theme, bg] of Object.entries(THEME_BACKGROUNDS))
      if (contrastRatio(colour, bg) < MIN_CONTRAST)
        throw new ProblemError('validation-failed', [
          { field: 'primaryColour', message: `Contrast below 4.5:1 against the ${theme} theme.` },
        ]);
  }
  const effective: SettingsPatch = {
    ...(patch.privacyPreset ? PRESETS[patch.privacyPreset] : {}),
    ...patch,
    ...(colour ? { primaryColour: colour } : {}),
  };
  return withOrganisation(d.db, actor.organisationId, async (trx) => {
    const before = await getSettings(trx);
    // U8 BR6.3, W11: switching to discard needs the Admin's choice about raw content kept so far.
    const toDiscard =
      effective.sensitiveContentPolicy === 'discard-raw-keep-excerpt' &&
      before.sensitiveContentPolicy !== 'discard-raw-keep-excerpt';
    if (toDiscard && !existingRawContent)
      throw new ProblemError('validation-failed', [
        { field: 'existingRawContent', message: 'Choose delete or keep for raw content.' },
      ]);
    if (toDiscard && existingRawContent === 'delete') await purgeRawContent(d.queue, trx);
    await updateSettings(trx, effective, actor.id);
    const after = await getSettings(trx);
    const changed = Object.fromEntries(
      (Object.keys(effective) as (keyof SettingsPatch)[])
        .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
        .map((k) => [k, { from: before[k], to: after[k] }]),
    );
    await insertActivity(trx, {
      actorId: actor.id,
      action: 'settings-change',
      subjectRef: 'settings',
      changedFields: toDiscard ? { ...changed, existingRawContent } : changed,
    });
    return after;
  });
}

/** U8 BR6.1, BR6.4: the sensitive-content policy and raw-content retention, in the caller's transaction. */
export async function readContentPolicy(trx: OrgTransaction) {
  const s = await getSettings(trx);
  return {
    sensitiveContentPolicy: s.sensitiveContentPolicy,
    rawContentRetentionDays: s.rawContentRetentionDays,
  };
}

/** BR5.4: whether personal-data requests are on (read inside the caller's transaction). */
export async function readPersonalDataSetting(trx: OrgTransaction) {
  return (await getSettings(trx)).personalDataRequests;
}
