import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Job } from '../../src/jobs/job-queue.ts';
import { u8Api, SYSTEM_TOKENS, type U8Api } from './harness.ts';

const DAY = 86_400_000;

/**
 * BR2.7, BR6.1 to BR6.4, W9 to W12 (AC6.5.1, AC6.5.2): who sees a source document, raw links,
 * switching to discard, retention, release, orphans and removing a connection.
 */
describe('sensitive content, removal and clean-up', () => {
  let f: U8Api;
  let admin: string;
  let citer: { id: string; cookie: string };
  let stranger: { id: string; cookie: string };
  let uploader: { id: string; cookie: string };
  let connectionId: string;

  beforeAll(async () => {
    f = await u8Api();
    admin = await f.ownerCookie('acme');
    citer = await f.personCookie('acme', 'Contributor');
    stranger = await f.personCookie('acme', 'Contributor');
    uploader = await f.personCookie('acme', 'Contributor');
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    await f.setPolicy('acme', 'keep-raw-admin-only');
    await f.su(
      `UPDATE organisation_settings SET raw_content_retention_days = NULL WHERE organisation_id = $1`,
      [org()],
    );
    await store().deleteMany((await store().list()).map((o) => o.key));
    f.clock.now = new Date();
    await f.kind();
    connectionId = await f.connection('acme', { sealedCredentials: null });
  });

  const org = () => f.s.acme.organisationId;
  const store = () => f.store.forOrganisation(org());
  const keys = async () => (await store().list()).map((o) => o.key).sort();

  /** A synced document with version 1's text (and raw) stored. */
  async function seeded(
    o: { storedAt?: Date; releasedAt?: Date; raw?: boolean; connection?: string } = {},
  ) {
    const doc = await f.document('acme', o.connection ?? connectionId);
    const textRef = `${org()}/docs/${doc}/1/text`;
    const rawRef = `${org()}/docs/${doc}/1/raw`;
    await store().put(textRef, 'Generated text of a document.');
    if (o.raw ?? true) await store().put(rawRef, Buffer.from('Generated raw bytes.'));
    await f.docVersion('acme', doc, {
      n: 1,
      hash: 'a'.repeat(64),
      textRef,
      rawRef: (o.raw ?? true) ? rawRef : null,
      ...(o.storedAt ? { storedAt: o.storedAt } : {}),
      ...(o.releasedAt ? { releasedAt: o.releasedAt } : {}),
    });
    return { doc, textRef, rawRef };
  }
  const version = async (doc: string) =>
    (await f.su(`SELECT * FROM source_document_versions WHERE source_document_id = $1`, [doc]))
      .rows[0];
  const runJob = (type: string, payload: Record<string, unknown> = {}) => {
    const job: Job = {
      jobId: `${type}/${randomUUID()}`,
      organisationId: org(),
      type,
      version: 1,
      payload,
      attempts: 1,
      maxAttempts: 3,
      createdAt: new Date(),
      runAfter: new Date(),
    };
    const handler = f.ingestion.contentJobs[type as keyof typeof f.ingestion.contentJobs];
    return handler(job);
  };
  const cite = (doc: string) =>
    f.item('acme', {
      sources: [
        {
          kind: 'system',
          title: 'Generated source',
          url: `https://acme.localhost/#/source-documents/${doc}`,
        },
      ],
    });
  const read = (doc: string, cookie: string, raw = false) =>
    f.call({ url: `/v1/source-documents/${doc}${raw ? '/raw' : ''}`, cookie });

  describe('who sees what', () => {
    it('an Admin gets the metadata and the text', async () => {
      const { doc } = await seeded();
      const res = await read(doc, admin);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        sourceDocumentId: doc,
        connectionId,
        kind: 'document',
        title: 'Generated document',
        status: 'active',
        text: 'Generated text of a document.',
        rawAvailable: true,
      });
    });

    it('a Contributor who can see a citing item gets metadata only, and 403 for raw', async () => {
      const { doc } = await seeded();
      await cite(doc);
      const res = await read(doc, citer.cookie);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ sourceDocumentId: doc, title: 'Generated document' });
      expect(res.json()).not.toHaveProperty('text');
      expect(res.json()).not.toHaveProperty('rawAvailable');
      expect((await read(doc, citer.cookie, true)).statusCode).toBe(403);
    });

    it('a Contributor who cannot see a citing item gets 404; the uploader sees their own upload', async () => {
      const { doc } = await seeded();
      expect((await read(doc, stranger.cookie)).statusCode).toBe(404);
      expect((await read(randomUUID(), admin)).statusCode).toBe(404);
      const up = await f.document('acme', await f.uploadConnection('acme'), {
        uploadedBy: uploader.id,
      });
      expect((await read(up, uploader.cookie)).statusCode).toBe(200);
      expect((await read(up, stranger.cookie)).statusCode).toBe(404);
    });
  });

  describe('download links', () => {
    it('the raw link downloads for 5 minutes, and each link is in the admin activity log', async () => {
      const { doc } = await seeded();
      const res = await read(doc, admin, true);
      expect(res.statusCode).toBe(200);
      const { url, expiresAt } = res.json() as { url: string; expiresAt: string };
      expect(new Date(expiresAt).getTime() - f.clock.now.getTime()).toBe(5 * 60_000);
      const got = await fetch(url);
      expect(got.status).toBe(200);
      expect(Buffer.from(await got.arrayBuffer()).toString()).toBe('Generated raw bytes.');
      // A link signed six minutes ago no longer works.
      f.clock.now = new Date(Date.now() - 6 * 60_000);
      const old = (await read(doc, admin, true)).json() as { url: string };
      expect((await fetch(old.url)).ok).toBe(false);
      const { rows } = await f.su(
        `SELECT subject_ref FROM admin_activity WHERE action = 'source-raw-link' AND subject_ref = $1`,
        [`source-document:${doc}`],
      );
      expect(rows.map((r) => r.subject_ref)).toEqual([
        `source-document:${doc}`,
        `source-document:${doc}`,
      ]);
    });

    it('answers 404 when the raw content is gone', async () => {
      const { doc } = await seeded({ raw: false });
      expect((await read(doc, admin, true)).statusCode).toBe(404);
    });
  });

  describe('switching to discard', () => {
    const put = (body: object) =>
      f.call({ method: 'PUT', url: '/v1/settings/organisation', cookie: admin, body });

    it('without existingRawContent the change is refused with 422', async () => {
      const res = await put({ sensitiveContentPolicy: 'discard-raw-keep-excerpt' });
      expect(res.statusCode).toBe(422);
      expect(JSON.stringify(res.json().errors)).toContain('existingRawContent');
      expect(
        (await f.row('organisation_settings', { organisation_id: org() }))
          ?.sensitive_content_policy,
      ).toBe('keep-raw-admin-only');
    });

    it('with delete, source.purge-raw leaves only unreleased text younger than 7 days', async () => {
      const young = await seeded();
      const old = await seeded({ storedAt: new Date(Date.now() - 8 * DAY) });
      const released = await seeded({ releasedAt: new Date() });
      const res = await put({
        sensitiveContentPolicy: 'discard-raw-keep-excerpt',
        existingRawContent: 'delete',
      });
      expect(res.statusCode).toBe(200);
      expect(await f.jobs('source.purge-raw')).toHaveLength(1);
      await runJob('source.purge-raw');
      expect(await keys()).toEqual([young.textRef]);
      expect(await version(young.doc)).toMatchObject({
        raw_content_ref: null,
        text_ref: young.textRef,
      });
      expect(await version(old.doc)).toMatchObject({ raw_content_ref: null, text_ref: null });
      expect(await version(released.doc)).toMatchObject({ text_ref: null });
      // Titles and paragraph indexes stay.
      expect(await f.row('source_documents', { source_document_id: old.doc })).toMatchObject({
        title: 'Generated document',
      });
      await runJob('source.purge-raw');
      expect(await keys()).toEqual([young.textRef]);
    });

    it('with keep, nothing is deleted and no job is queued', async () => {
      const s = await seeded();
      const res = await put({
        sensitiveContentPolicy: 'discard-raw-keep-excerpt',
        existingRawContent: 'keep',
      });
      expect(res.statusCode).toBe(200);
      expect(await f.jobs('source.purge-raw')).toEqual([]);
      expect(await keys()).toEqual([s.rawRef, s.textRef].sort());
    });
  });

  describe('retention', () => {
    it('deletes raw and text older than the retention period, and sync runs over 30 days old', async () => {
      await f.su(
        `UPDATE organisation_settings SET raw_content_retention_days = 30 WHERE organisation_id = $1`,
        [org()],
      );
      const old = await seeded({ storedAt: new Date(Date.now() - 31 * DAY) });
      const recent = await seeded({ storedAt: new Date(Date.now() - 10 * DAY) });
      await f.su(
        `INSERT INTO sync_runs (organisation_id, connection_id, trigger, started_at) VALUES ($1, $2, 'scheduled', now() - interval '31 days'), ($1, $2, 'scheduled', now())`,
        [org(), connectionId],
      );
      await runJob('source.retention');
      expect(await keys()).toEqual([recent.rawRef, recent.textRef].sort());
      expect(await version(old.doc)).toMatchObject({ raw_content_ref: null, text_ref: null });
      const { rows } = await f.su(`SELECT 1 FROM sync_runs WHERE connection_id = $1`, [
        connectionId,
      ]);
      expect(rows).toHaveLength(1);
      await runJob('source.retention');
    });

    it('with no retention period set, deletes nothing', async () => {
      const old = await seeded({ storedAt: new Date(Date.now() - 400 * DAY) });
      await runJob('source.retention');
      expect(await keys()).toEqual([old.rawRef, old.textRef].sort());
    });
  });

  describe('release (W12)', () => {
    const release = (doc: string) =>
      f.call({
        method: 'POST',
        url: `/internal/ingestion/source-documents/${doc}/versions/${'a'.repeat(64)}/release`,
        host: 'api',
        token: SYSTEM_TOKENS.worker,
        headers: { 'x-organisation-id': org(), 'content-type': 'application/json' },
        body: {},
      });

    it('under discard deletes the text', async () => {
      await f.setPolicy('acme', 'discard-raw-keep-excerpt');
      const s = await seeded({ raw: false });
      expect((await release(s.doc)).statusCode).toBe(200);
      expect(await keys()).toEqual([]);
      expect(await version(s.doc)).toMatchObject({ text_ref: null, released_at: expect.any(Date) });
    });

    it('under keep only marks it released', async () => {
      const s = await seeded();
      expect((await release(s.doc)).statusCode).toBe(200);
      expect(await keys()).toEqual([s.rawRef, s.textRef].sort());
      expect(await version(s.doc)).toMatchObject({
        text_ref: s.textRef,
        released_at: expect.any(Date),
      });
    });

    it('the version read answers the text key, or gone once removed', async () => {
      const s = await seeded();
      const get = () =>
        f.call({
          url: `/internal/ingestion/source-documents/${s.doc}/versions/${'a'.repeat(64)}`,
          host: 'api',
          token: SYSTEM_TOKENS.worker,
          headers: { 'x-organisation-id': org() },
        });
      expect((await get()).json()).toMatchObject({
        textKey: s.textRef,
        excerptIndex: [],
        title: 'Generated document',
      });
      await f.su(
        `UPDATE source_document_versions SET text_ref = NULL WHERE source_document_id = $1`,
        [s.doc],
      );
      expect((await get()).json()).toEqual({ gone: true });
    });
  });

  describe('orphans', () => {
    it('deletes unreferenced objects older than a day and keeps referenced and upload objects', async () => {
      const s = await seeded();
      const upload = await f.document('acme', await f.uploadConnection('acme'), {
        status: 'processing',
        uploadObjectRef: `${org()}/uploads/${randomUUID()}`,
      });
      const uploadRef = (await f.row('source_documents', { source_document_id: upload }))!
        .upload_object_ref as string;
      await store().put(uploadRef, 'Generated upload bytes.');
      const orphan = `${org()}/docs/${randomUUID()}/1/text`;
      await store().put(orphan, 'Generated orphan.');
      // Not older than a day yet: kept.
      await runJob('source.orphan-cleanup');
      expect(await keys()).toContain(orphan);
      f.clock.now = new Date(Date.now() + 2 * DAY);
      await runJob('source.orphan-cleanup');
      expect(await keys()).toEqual([s.rawRef, s.textRef, uploadRef].sort());
      await runJob('source.orphan-cleanup');
    });

    it('resets the cursor when a referenced synced object is missing, and marks a missing upload damaged', async () => {
      await f.su(`UPDATE connections SET cursor = 'page-9' WHERE connection_id = $1`, [
        connectionId,
      ]);
      const s = await seeded();
      await store().delete(s.textRef);
      const upload = await f.document('acme', await f.uploadConnection('acme'), {
        status: 'processing',
        uploadedBy: uploader.id,
        uploadObjectRef: `${org()}/uploads/${randomUUID()}`,
      });
      await runJob('source.orphan-cleanup');
      expect(await f.row('connections', { connection_id: connectionId })).toMatchObject({
        cursor: null,
      });
      expect(await version(s.doc)).toMatchObject({ text_ref: null });
      expect(await f.row('source_documents', { source_document_id: upload })).toMatchObject({
        status: 'unreadable',
        unreadable_reason: 'damaged',
        upload_object_ref: null,
      });
      const told = await f.notifications({ recipientId: uploader.id });
      expect(told.map((n) => n.kind)).toEqual(['upload-unreadable']);
    });
  });

  describe('removing a connection', () => {
    it('unsubscribes first, then deletes credentials, secret, text and raw, keeping titles, links and indexes', async () => {
      const sealed = { keyVersion: 1, nonce: 'n', ciphertext: 'c', authTag: 't' };
      const removed = await f.connection('acme', { state: 'removed', sealedCredentials: sealed });
      await f.su(
        `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash, provider_subscription_id, sealed_secret)
         VALUES ($1, $2, $3, 'sub-1', $4)`,
        [removed, org(), randomUUID(), JSON.stringify(sealed)],
      );
      const a = await seeded({ connection: removed });
      const b = await seeded({ connection: removed });
      const kept = await seeded();

      await runJob('source.remove-content', { connectionId: removed });
      // Credentials are still there for the unsubscribe; nothing deleted yet.
      expect(await f.jobs('connection.push-setup')).toEqual([
        expect.objectContaining({ payload: { connectionId: removed, remove: true } }),
      ]);
      expect((await keys()).length).toBe(6);

      // The worker unsubscribed and reported it.
      await f.ingestion.push.record(org(), removed, { status: 'removed' });
      expect(await f.row('connections', { connection_id: removed })).toMatchObject({
        sealed_credentials: null,
      });
      expect(await f.row('push_subscriptions', { connection_id: removed })).toBeUndefined();
      expect(await f.jobs('source.remove-content')).toHaveLength(1);

      await runJob('source.remove-content', { connectionId: removed });
      expect(await keys()).toEqual([kept.rawRef, kept.textRef].sort());
      for (const d of [a.doc, b.doc]) {
        expect(await version(d)).toMatchObject({
          text_ref: null,
          raw_content_ref: null,
          excerpt_index: [],
        });
        expect(await f.row('source_documents', { source_document_id: d })).toMatchObject({
          title: 'Generated document',
        });
      }
      // Idempotent: a repeat finds nothing left to do.
      await runJob('source.remove-content', { connectionId: removed });
    });

    it('resumes after a crash: objects already gone count as deleted', async () => {
      const removed = await f.connection('acme', { state: 'removed', sealedCredentials: null });
      const a = await seeded({ connection: removed });
      const b = await seeded({ connection: removed });
      // A crash after deleting a's objects but before nulling its references.
      await store().deleteMany([a.textRef, a.rawRef]);
      await runJob('source.remove-content', { connectionId: removed });
      expect(await keys()).toEqual([]);
      expect(await version(a.doc)).toMatchObject({ text_ref: null, raw_content_ref: null });
      expect(await version(b.doc)).toMatchObject({ text_ref: null, raw_content_ref: null });
    });

    it('does nothing for a connection that is not removed', async () => {
      const s = await seeded();
      await runJob('source.remove-content', { connectionId });
      expect(await keys()).toEqual([s.rawRef, s.textRef].sort());
    });
  });
});
