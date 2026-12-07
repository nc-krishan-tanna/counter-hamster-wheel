/**
 * Meet transcripts by organiser (BR3.6, BR3.7): the chosen people plus the active members of the
 * chosen groups (nested included), sorted and deduplicated. For each, acting as that person, the
 * conference records that ended since `meetSince` minus a day, and their saved transcripts.
 * `meetSeen` stops a transcript being reported twice; `meetPosition` keeps the place across calls.
 */
import type { Change, ScopeSelection } from '../contract.ts';
import { getJson, path } from './client.ts';
import { shortHash, type GoogleCursor } from './cursor.ts';
import { isRefusal, MESSAGES, notSupported } from './errors.ts';
import { conferenceRecordListSchema, memberListSchema, transcriptListSchema } from './schemas.ts';
import { adminToken, confirm, lookUpPerson, reachable } from './subjects.ts';
import { allow, tokenFor, type Session } from './token.ts';

const LOOKBACK_MS = 86_400_000;

export interface Budget {
  report(change: Change): void;
  full(): boolean;
  late(): boolean;
  read(): void;
  started: number;
}

/** BR3.7: organisers and the chosen scope each was found under (the first one). */
export async function resolveOrganisers(s: Session, scopes: readonly ScopeSelection[]) {
  const organisers = new Map<string, string>();
  const add = (email: string, scopeId: string) => {
    if (!organisers.has(email)) organisers.set(email, scopeId);
  };
  for (const { scopeId } of scopes) {
    if (scopeId.startsWith('person:')) {
      const person = await reachable(scopeId, () =>
        lookUpPerson(s, scopeId.slice('person:'.length)),
      );
      if (!person) throw notSupported(MESSAGES.unreachable(scopeId));
      if (person.suspended) continue;
      allow(s, person.primaryEmail);
      add(person.primaryEmail, scopeId);
    } else if (scopeId.startsWith('group:')) {
      const group = scopeId.slice('group:'.length);
      let pageToken: string | undefined;
      do {
        const page = await reachable(scopeId, async () =>
          getJson(
            s.ctx,
            {
              host: 'admin',
              path: path`/admin/directory/v1/groups/${group}/members`,
              query: { includeDerivedMembership: true, maxResults: 200, pageToken },
              token: await adminToken(s),
            },
            'directory.members.list',
            memberListSchema,
          ),
        );
        for (const m of page.members) {
          if (m.type !== 'USER' || !m.email || (m.status && m.status !== 'ACTIVE')) continue;
          const email = m.email.toLowerCase();
          if (!organisers.has(email) && (await confirm(s, email))) add(email, scopeId);
        }
        pageToken = page.nextPageToken;
      } while (pageToken);
    }
  }
  return [...organisers.entries()]
    .map(([email, scopeId]) => ({ email, scopeId }))
    .sort((a, b) => (a.email < b.email ? -1 : 1));
}

/** The documents of an organiser's saved transcripts; [] when Meet refuses them (BR3.6). */
async function savedTranscripts(s: Session, organiser: string, since: string) {
  const token = await tokenFor(s, organiser);
  const documents: string[] = [];
  try {
    let pageToken: string | undefined;
    do {
      const records = await getJson(
        s.ctx,
        {
          host: 'meet',
          path: '/v2/conferenceRecords',
          query: { filter: `end_time>="${since}"`, pageSize: 100, pageToken },
          token,
        },
        'meet.conferenceRecords.list',
        conferenceRecordListSchema,
      );
      for (const record of records.conferenceRecords) {
        const recordId = record.name.slice('conferenceRecords/'.length);
        let transcriptPage: string | undefined;
        do {
          const list = await getJson(
            s.ctx,
            {
              host: 'meet',
              path: path`/v2/conferenceRecords/${recordId}/transcripts`,
              query: { pageSize: 100, pageToken: transcriptPage },
              token,
            },
            'meet.transcripts.list',
            transcriptListSchema,
          );
          for (const t of list.transcripts)
            if (t.state === 'FILE_GENERATED' && t.document) documents.push(t.document);
          transcriptPage = list.nextPageToken;
        } while (transcriptPage);
      }
      pageToken = records.nextPageToken;
    } while (pageToken);
  } catch (error) {
    // No Meet licence, or no longer allowed: skipped until they can be read (BR3.6).
    if (isRefusal(error, 403) || isRefusal(error, 404)) return [];
    throw error;
  }
  return documents;
}

/** Runs (or resumes) the transcript pass; true when every organiser is done. */
export async function meetPass(
  s: Session,
  scopes: readonly ScopeSelection[],
  cursor: GoogleCursor,
  budget: Budget,
): Promise<boolean> {
  const organisers = await resolveOrganisers(s, scopes);
  const since = new Date(
    Date.parse(cursor.meetSince ?? new Date(budget.started).toISOString()) - LOOKBACK_MS,
  ).toISOString();
  const seen = cursor.meetSeen ?? [];
  for (const [i, { email, scopeId }] of organisers.entries()) {
    if (i < (cursor.meetPosition ?? 0)) continue;
    if (budget.full() || budget.late()) {
      cursor.meetPosition = i;
      cursor.meetSeen = seen;
      return false;
    }
    budget.read();
    for (const documentId of await savedTranscripts(s, email, since)) {
      const externalId = `meet:${email}:${documentId}`;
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
  delete cursor.meetPosition;
  cursor.meetSeen = seen;
  cursor.meetSince = new Date(budget.started).toISOString();
  return true;
}
