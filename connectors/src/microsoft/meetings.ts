/**
 * The transcript pass (W6; BR3.7, BR3.9, BR1.3). Organisers are the chosen people plus the enabled
 * transitive members of the chosen groups, deduplicated and sorted. For each, the transcripts of
 * meetings they organised created since meetSince minus 24 hours (getAllTranscripts). `meetSeen`
 * stops a transcript being reported twice; `meetPosition` keeps the place across calls. Channel
 * meetings (BR3.8) are left for later (Q2 A).
 */
import type { ScopeSelection } from '../contract.ts';
import { graphGet, graphPages, graphUrl, MESSAGE_LIMIT_BYTES, path } from './client.ts';
import { shortHash, type Budget, type MicrosoftCursor } from './cursor.ts';
import { reachable } from './drives.ts';
import { isRefusal, MESSAGES, notSupported } from './errors.ts';
import { memberPageSchema, transcriptPageSchema, userSchema } from './schemas.ts';
import type { Session } from './token.ts';

const LOOKBACK_MS = 86_400_000;

export const meetExternalId = (organiserId: string, meetingId: string, transcriptId: string) =>
  `meet:${organiserId}:${meetingId}:${transcriptId}`;

/** BR3.7, BR3.9: organisers and the chosen scope each was first found under. */
export async function resolveOrganisers(s: Session, scopes: readonly ScopeSelection[]) {
  const organisers = new Map<string, string>();
  const add = (id: string, scopeId: string) => {
    if (!organisers.has(id)) organisers.set(id, scopeId);
  };
  for (const { scopeId, kind } of scopes) {
    if (kind !== 'meeting') continue;
    const [type, id] = scopeId.split(':');
    if (type === 'person' && id) {
      const person = await reachable(scopeId, () =>
        graphGet(
          s,
          graphUrl(path`/users/${id}`, { $select: 'id,accountEnabled' }),
          'user.get',
          userSchema,
        ),
      );
      if (person.accountEnabled !== false) add(person.id, scopeId);
    } else if (type === 'group' && id) {
      await reachable(scopeId, async () => {
        for await (const page of graphPages(
          s,
          graphUrl(path`/groups/${id}/transitiveMembers`, {
            $select: 'id,accountEnabled',
            $top: 999,
          }),
          'group.members',
          memberPageSchema,
        ))
          for (const m of page.value)
            if (m['@odata.type'] === '#microsoft.graph.user' && m.accountEnabled === true)
              add(m.id, scopeId);
      });
    } else throw notSupported(MESSAGES.unreachable(scopeId));
  }
  return [...organisers.entries()]
    .map(([id, scopeId]) => ({ id, scopeId }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** An organiser's transcripts since `since`, or null when Teams refuses them (BR3.7). */
async function transcriptsOf(s: Session, organiserId: string, since: string) {
  // The id is encoded like any path part, and its quotes too, so it cannot leave the literal.
  const quoted = encodeURIComponent(organiserId).replace(/'/g, '%27');
  const url = graphUrl(
    `${path`/users/${organiserId}`}/onlineMeetings/getAllTranscripts(meetingOrganizerUserId='${quoted}',startDateTime=${since})`,
  );
  const found = [];
  try {
    for await (const page of graphPages(
      s,
      url,
      'meetings.transcripts',
      transcriptPageSchema,
      MESSAGE_LIMIT_BYTES,
    ))
      found.push(...page.value);
  } catch (error) {
    // No Teams licence, gone, or not allowed by the access policy: skipped (BR3.7).
    if (isRefusal(error, 403) || isRefusal(error, 404)) return null;
    throw error;
  }
  return found;
}

/** Runs (or resumes) the transcript pass; true when every organiser is done. */
export async function meetPass(
  s: Session,
  scopes: readonly ScopeSelection[],
  cursor: MicrosoftCursor,
  budget: Budget,
): Promise<boolean> {
  const organisers = await resolveOrganisers(s, scopes);
  const since = new Date(
    Date.parse(cursor.meetSince ?? new Date(budget.started).toISOString()) - LOOKBACK_MS,
  ).toISOString();
  const seen = cursor.meetSeen ?? [];
  let refused = 0;
  let tried = 0;
  for (const [i, { id, scopeId }] of organisers.entries()) {
    if (i < (cursor.meetPosition ?? 0)) continue;
    if (budget.full() || budget.late()) {
      cursor.meetPosition = i;
      cursor.meetSeen = seen;
      return false;
    }
    budget.read();
    tried += 1;
    const transcripts = await transcriptsOf(s, id, since);
    if (!transcripts) {
      refused += 1;
      continue;
    }
    for (const t of transcripts) {
      const externalId = meetExternalId(id, t.meetingId, t.id);
      const hash = shortHash(externalId);
      if (seen.includes(hash)) continue;
      if (budget.full()) {
        // This organiser is read again next call; meetSeen keeps what was already reported.
        cursor.meetPosition = i;
        cursor.meetSeen = seen;
        return false;
      }
      budget.report({ type: 'upsert', externalId, scopeId });
      seen.push(hash);
    }
  }
  // BR1.3: every organiser refused means the access policy does not cover this app.
  if (tried > 0 && refused === tried && cursor.meetPosition === undefined)
    throw notSupported(MESSAGES.accessPolicy);
  delete cursor.meetPosition;
  cursor.meetSeen = seen;
  cursor.meetSince = new Date(budget.started).toISOString();
  return true;
}
