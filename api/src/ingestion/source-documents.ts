/**
 * Reading source documents (W9, BR6.2) and the extraction hand-off for U9 (W12).
 *
 * Metadata goes to Admins, to the uploader of their own upload, and to people who can see an item
 * whose current or past version cites the document; everyone else gets 404. Admins also get the
 * text and a 5-minute raw download link, each link recorded in the admin activity log; any other
 * caller asking for raw content gets 403. A citation is a source whose `url` is the document's
 * address (`.../source-documents/<id>`), the only reference U3's `Source` carries.
 */
import { sql } from 'kysely';
import type { Principal } from '../access/principal.ts';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { ProblemError } from '../domain/errors.ts';
import { insertActivity, readContentPolicy } from '../settings/index.ts';
import type { IngestionCore } from './core.ts';
import { ObjectKeyError } from './object-store.ts';

/** Security design, Object store: raw links live 5 minutes. */
export const RAW_LINK_SECONDS = 300;

const HASH = /^[0-9a-f]{64}$/;

function documentRow(trx: OrgTransaction, sourceDocumentId: string) {
  return trx
    .selectFrom('source_documents as d')
    .leftJoin('source_document_versions as v', (j) =>
      j
        .onRef('v.source_document_id', '=', 'd.source_document_id')
        .onRef('v.version_number', '=', 'd.current_version'),
    )
    .select([
      'd.source_document_id as sourceDocumentId',
      'd.connection_id as connectionId',
      'd.kind',
      'd.title',
      'd.url',
      'd.author',
      'd.status',
      'd.unreadable_reason as unreadableReason',
      'd.source_timestamp as sourceTimestamp',
      'd.current_version as currentVersion',
      'd.uploaded_by as uploadedBy',
      'v.text_ref as textRef',
      'v.raw_content_ref as rawRef',
    ])
    .where('d.source_document_id', '=', sourceDocumentId)
    .executeTakeFirst();
}

/** BR6.2: an item version (current or past) of this organisation cites the document. */
async function cited(trx: OrgTransaction, sourceDocumentId: string) {
  const row = await trx
    .selectFrom('item_versions as v')
    .select(sql<number>`1`.as('one'))
    .where(
      sql<boolean>`EXISTS (SELECT 1 FROM jsonb_array_elements(v.sources) s
                    WHERE s->>'url' LIKE ${`%/source-documents/${sourceDocumentId}`})`,
    )
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

export function createSourceDocuments(c: IngestionCore) {
  const versionOf = (trx: OrgTransaction, sourceDocumentId: string, contentHash: string) =>
    trx
      .selectFrom('source_document_versions as v')
      .innerJoin('source_documents as d', 'd.source_document_id', 'v.source_document_id')
      .select([
        'v.version_number as versionNumber',
        'v.text_ref as textRef',
        'v.excerpt_index as excerptIndex',
        'v.changed_at as changedAt',
        'd.title',
        'd.url',
        'd.author',
      ])
      .where('v.source_document_id', '=', sourceDocumentId)
      .where('v.content_hash', '=', contentHash)
      .executeTakeFirst();

  return {
    /** `GET /v1/source-documents/{id}`. */
    async read(principal: Principal, sourceDocumentId: string) {
      const org = principal.organisationId;
      const { doc, admin } = await c.inOrg(org, async (trx) => {
        const doc = await documentRow(trx, sourceDocumentId);
        if (!doc) throw new ProblemError('not-found');
        const admin = principal.role === 'Admin';
        if (!admin && doc.uploadedBy !== principal.id && !(await cited(trx, sourceDocumentId)))
          throw new ProblemError('not-found');
        return { doc, admin };
      });
      const meta = {
        sourceDocumentId: doc.sourceDocumentId,
        connectionId: doc.connectionId,
        kind: doc.kind,
        title: doc.title,
        url: doc.url,
        author: doc.author,
        status: doc.status,
        unreadableReason: doc.unreadableReason,
        sourceTimestamp: doc.sourceTimestamp.toISOString(),
        currentVersion: doc.currentVersion,
      };
      if (!admin) return meta;
      let text: string | null = null;
      if (doc.textRef)
        text = await c.store
          .forOrganisation(org)
          .get(doc.textRef)
          .then((b) => b.toString('utf8'))
          .catch((error: unknown) => {
            if (error instanceof ObjectKeyError) return null;
            throw error;
          });
      return { ...meta, text, rawAvailable: doc.rawRef !== null };
    },

    /** `GET /v1/source-documents/{id}/raw`: Admin only; a 5-minute link, logged. */
    async rawLink(principal: Principal, sourceDocumentId: string) {
      if (principal.role !== 'Admin') throw new ProblemError('forbidden');
      const org = principal.organisationId;
      const now = c.now();
      const doc = await c.inOrg(org, async (trx) => {
        const doc = await documentRow(trx, sourceDocumentId);
        if (!doc?.rawRef) throw new ProblemError('not-found');
        await insertActivity(trx, {
          actorId: principal.id,
          action: 'source-raw-link',
          subjectRef: `source-document:${sourceDocumentId}`,
        });
        return doc;
      });
      const url = await c.store.forOrganisation(org).presignGet(doc.rawRef as string, {
        expiresInSeconds: RAW_LINK_SECONDS,
        filename: doc.title,
        signedAt: now,
      });
      return { url, expiresAt: new Date(now.getTime() + RAW_LINK_SECONDS * 1000).toISOString() };
    },

    /** W12: the version's text key and paragraph index for U9, or `gone`. */
    async version(organisationId: string, sourceDocumentId: string, contentHash: string) {
      if (!HASH.test(contentHash)) throw new ProblemError('not-found');
      return c.inOrg(organisationId, async (trx) => {
        const v = await versionOf(trx, sourceDocumentId, contentHash);
        if (!v) throw new ProblemError('not-found');
        if (!v.textRef) return { gone: true as const };
        return {
          textKey: v.textRef,
          excerptIndex: v.excerptIndex,
          title: v.title,
          url: v.url,
          author: v.author,
          changedAt: v.changedAt.toISOString(),
        };
      });
    },

    /** W12 release (BR6.1): marks it released; under discard the text is removed. */
    async release(organisationId: string, sourceDocumentId: string, contentHash: string) {
      if (!HASH.test(contentHash)) throw new ProblemError('not-found');
      const remove = await c.inOrg(organisationId, async (trx) => {
        const v = await versionOf(trx, sourceDocumentId, contentHash);
        if (!v) throw new ProblemError('not-found');
        await trx
          .updateTable('source_document_versions')
          .set({ released_at: sql`coalesce(released_at, now())` })
          .where('source_document_id', '=', sourceDocumentId)
          .where('version_number', '=', v.versionNumber)
          .execute();
        const discard =
          (await readContentPolicy(trx)).sensitiveContentPolicy === 'discard-raw-keep-excerpt';
        return discard && v.textRef ? { ...v, textRef: v.textRef } : null;
      });
      if (remove) {
        await c.store.forOrganisation(organisationId).delete(remove.textRef);
        await c.inOrg(organisationId, (trx) =>
          trx
            .updateTable('source_document_versions')
            .set({ text_ref: null, text_expires_at: null })
            .where('source_document_id', '=', sourceDocumentId)
            .where('version_number', '=', remove.versionNumber)
            .execute(),
        );
      }
      return { released: true };
    },
  };
}

export type SourceDocuments = ReturnType<typeof createSourceDocuments>;
