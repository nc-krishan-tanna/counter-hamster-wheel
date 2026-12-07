import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { multipart, u8Api, type U8Api } from './harness.ts';

const fixture = (name: string) =>
  readFileSync(new URL(`../../../test/fixtures/u8/${name}`, import.meta.url));

const MB = 1024 * 1024;

const ALLOWED: [string, string][] = [
  ['sample.pdf', 'application/pdf'],
  ['sample.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['sample.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['sample.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['sample.txt', 'text/plain'],
  ['sample.md', 'text/markdown'],
];

/** W8 (BR5.1, BR5.2, BR5.4, BR5.5; AC1.5.1 to AC1.5.3; NFR10.3, NFR10.8): upload intake. */
describe('POST /v1/uploads and GET /v1/uploads/{id}', () => {
  let f: U8Api;
  let admin: string;
  let contributor: { id: string; cookie: string };
  let other: { id: string; cookie: string };
  let reader: { id: string; cookie: string };

  beforeAll(async () => {
    f = await u8Api();
    admin = await f.ownerCookie('acme');
    contributor = await f.personCookie('acme', 'Contributor');
    other = await f.personCookie('acme', 'Contributor');
    reader = await f.personCookie('acme', 'Reader');
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    const store = f.store.forOrganisation(f.s.acme.organisationId);
    await store.deleteMany((await store.list()).map((o) => o.key));
  });

  const upload = (
    cookie: string,
    filename: string,
    bytes: Buffer | string,
    key: string = randomUUID(),
  ) => {
    const body = multipart(filename, bytes);
    return f.call({
      method: 'POST',
      url: '/v1/uploads',
      cookie,
      payload: body.payload,
      headers: { 'content-type': body.contentType, 'idempotency-key': key },
    });
  };
  const uploads = async () =>
    (
      await f.su(`SELECT * FROM source_documents WHERE connection_id = $1`, [
        await f.uploadConnection('acme'),
      ])
    ).rows;
  const stored = () =>
    f.store.forOrganisation(f.s.acme.organisationId).list(`${f.s.acme.organisationId}/uploads/`);

  describe('refusals', () => {
    it('refuses a Reader with 403 before reading the body', async () => {
      // Over the size limit: a body that was read would answer 413, not 403.
      const res = await upload(reader.cookie, 'big.pdf', Buffer.alloc(26 * MB, 0x20));
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('forbidden');
      expect(await uploads()).toEqual([]);
      expect(await stored()).toEqual([]);
    });

    it.each(ALLOWED)(
      'accepts %s with 202, a processing source document and upload.process queued',
      async (name, mediaType) => {
        const res = await upload(contributor.cookie, name, fixture(name));
        expect(res.statusCode).toBe(202);
        const body = res.json();
        expect(body).toMatchObject({ sourceDocumentId: expect.any(String), status: 'processing' });
        const id = body.sourceDocumentId as string;
        const [doc] = await uploads();
        expect(doc).toMatchObject({
          source_document_id: id,
          external_id: id,
          status: 'processing',
          title: name,
          media_type: mediaType,
          byte_size: String(fixture(name).length),
          uploaded_by: contributor.id,
          upload_object_ref: `${f.s.acme.organisationId}/uploads/${id}`,
          current_version: null,
        });
        const object = await f.store
          .forOrganisation(f.s.acme.organisationId)
          .get(`${f.s.acme.organisationId}/uploads/${id}`);
        expect(object.equals(fixture(name))).toBe(true);
        const jobs = await f.jobs('upload.process');
        expect(jobs).toEqual([
          expect.objectContaining({
            organisationId: f.s.acme.organisationId,
            payload: { sourceDocumentId: id },
          }),
        ]);
      },
    );

    it('refuses an empty file with 422 and stores nothing', async () => {
      const res = await upload(contributor.cookie, 'empty.txt', fixture('empty.txt'));
      expect(res.statusCode).toBe(422);
      expect(JSON.stringify(res.json().errors)).toMatch(/empty/i);
      expect(await uploads()).toEqual([]);
      expect(await stored()).toEqual([]);
    });

    it('refuses a file of 25 MB + 1 byte with 413 and removes the partial object', async () => {
      const big = Buffer.alloc(25 * MB + 1, 0x41);
      big.write('%PDF-1.4\n', 0);
      const res = await upload(contributor.cookie, 'big.pdf', big);
      expect(res.statusCode).toBe(413);
      expect(await uploads()).toEqual([]);
      expect(await stored()).toEqual([]);
      expect(await f.jobs('upload.process')).toEqual([]);
    });

    it('accepts a file of exactly 25 MB', async () => {
      const exact = Buffer.alloc(25 * MB, 0x41);
      exact.write('%PDF-1.4\n', 0);
      expect((await upload(contributor.cookie, 'exact.pdf', exact)).statusCode).toBe(202);
    });

    it('refuses a renamed executable with 422, naming the allowed types', async () => {
      const exe = Buffer.concat([Buffer.from('MZ\x90\x00\x03\x00', 'latin1'), Buffer.alloc(512)]);
      const res = await upload(contributor.cookie, 'report.pdf', exe);
      expect(res.statusCode).toBe(422);
      const errors = JSON.stringify(res.json().errors);
      for (const t of ['PDF', 'Word', 'PowerPoint', 'Excel', 'text', 'Markdown'])
        expect(errors).toContain(t);
      expect(await uploads()).toEqual([]);
      expect(await stored()).toEqual([]);
    });

    it('refuses a zip that is no Office file, and text that is not UTF-8', async () => {
      const zip = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), Buffer.alloc(64)]);
      expect((await upload(contributor.cookie, 'notes.docx', zip)).statusCode).toBe(422);
      const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
      expect((await upload(contributor.cookie, 'notes.txt', latin1)).statusCode).toBe(422);
    });

    it('refuses a request without a file or without an Idempotency-Key with 422', async () => {
      const body = multipart('sample.txt', fixture('sample.txt'));
      const noKey = await f.call({
        method: 'POST',
        url: '/v1/uploads',
        cookie: contributor.cookie,
        payload: body.payload,
        headers: { 'content-type': body.contentType },
      });
      expect(noKey.statusCode).toBe(422);
      const noFile = await f.call({
        method: 'POST',
        url: '/v1/uploads',
        cookie: contributor.cookie,
        body: { file: 'not a file' },
        headers: { 'idempotency-key': randomUUID() },
      });
      expect([415, 422]).toContain(noFile.statusCode);
      expect(await uploads()).toEqual([]);
    });
  });

  describe('idempotency', () => {
    it('the same Idempotency-Key returns the first upload; another key makes a new one', async () => {
      const key = randomUUID();
      const first = await upload(contributor.cookie, 'sample.txt', fixture('sample.txt'), key);
      const again = await upload(contributor.cookie, 'sample.txt', fixture('sample.txt'), key);
      expect(again.statusCode).toBe(202);
      expect(again.json().sourceDocumentId).toBe(first.json().sourceDocumentId);
      expect(await uploads()).toHaveLength(1);
      expect(await f.jobs('upload.process')).toHaveLength(1);
      const other = await upload(contributor.cookie, 'sample.txt', fixture('sample.txt'));
      expect(other.json().sourceDocumentId).not.toBe(first.json().sourceDocumentId);
      expect(await uploads()).toHaveLength(2);
    });

    it("one person's key does not find another person's upload", async () => {
      const key = randomUUID();
      const mine = await upload(contributor.cookie, 'sample.txt', fixture('sample.txt'), key);
      const theirs = await upload(other.cookie, 'sample.txt', fixture('sample.txt'), key);
      expect(theirs.json().sourceDocumentId).not.toBe(mine.json().sourceDocumentId);
    });
  });

  describe('status visibility', () => {
    it('the uploader and an Admin see the status; another Contributor gets 404', async () => {
      const id = (await upload(contributor.cookie, 'sample.md', fixture('sample.md'))).json()
        .sourceDocumentId as string;
      const status = (cookie: string) => f.call({ url: `/v1/uploads/${id}`, cookie });
      const own = await status(contributor.cookie);
      expect(own.statusCode).toBe(200);
      expect(own.json()).toEqual({
        sourceDocumentId: id,
        status: 'processing',
        unreadableReason: null,
        title: 'sample.md',
        byteSize: fixture('sample.md').length,
        uploadedAt: expect.any(String),
      });
      expect((await status(admin)).statusCode).toBe(200);
      expect((await status(other.cookie)).statusCode).toBe(404);
      expect((await f.call({ url: `/v1/uploads/${randomUUID()}`, cookie: admin })).statusCode).toBe(
        404,
      );
    });

    it('a synced document is not an upload: 404', async () => {
      await f.kind();
      const c = await f.connection('acme');
      const doc = await f.document('acme', c);
      expect((await f.call({ url: `/v1/uploads/${doc}`, cookie: admin })).statusCode).toBe(404);
    });
  });
});

describe('POST /v1/uploads with the object store down', () => {
  let f: U8Api;
  let contributor: { id: string; cookie: string };

  beforeAll(async () => {
    f = await u8Api({ garage: false });
    contributor = await f.personCookie('acme', 'Contributor');
  });
  afterAll(() => f.close());

  it('answers 503 and stores nothing', async () => {
    const body = multipart('sample.txt', 'Generated text for a store that is down.');
    const res = await f.call({
      method: 'POST',
      url: '/v1/uploads',
      cookie: contributor.cookie,
      payload: body.payload,
      headers: { 'content-type': body.contentType, 'idempotency-key': randomUUID() },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe('dependency-unavailable');
    const { rows } = await f.su(
      `SELECT 1 FROM source_documents WHERE organisation_id = $1 AND uploaded_by IS NOT NULL`,
      [f.s.acme.organisationId],
    );
    expect(rows).toEqual([]);
    expect(await f.jobs('upload.process')).toEqual([]);
  }, 60_000);
});
