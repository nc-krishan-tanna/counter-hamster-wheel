import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testFixture } from '@ce/connectors/test-fixture/index';
import { chat, exportZip } from '../../../connectors/test/chatgpt/export-fixtures.ts';
import { bytesOf } from '../../../connectors/test/chatgpt/zip-writer.ts';
import { multipart, u8Api, type U8Api } from './harness.ts';

const MAX = 64 * 1024;
const P1 = 'project:g-p-generated000001';

/** U13 BR2.2, BR5.1, BR5.4, BR5.5, BR6.3, NFR5.36: the export routes on U8's test server. */
describe('export routes', () => {
  let f: U8Api;
  let admin: string;
  let contributor: { id: string; cookie: string };
  let other: { id: string; cookie: string };
  let reader: { id: string; cookie: string };
  let connection: string;

  const zip = () => bytesOf(exportZip([chat('c-1', 'g-p-generated000001')]));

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
    await f.su(`DELETE FROM export_imports`);
    const store = f.store.forOrganisation(f.s.acme.organisationId);
    await store.deleteMany((await store.list()).map((o) => o.key));
    testFixture.setExportImport({
      label: 'Generated export',
      mediaTypes: ['application/zip'],
      maxBytes: MAX,
    });
    connection = await f.connection('acme', { account: null, scopes: [] });
  });

  const upload = (cookie: string, bytes: Buffer, key = randomUUID(), c = connection) => {
    const body = multipart('export.zip', bytes);
    return f.call({
      method: 'POST',
      url: `/v1/connections/${c}/exports`,
      cookie,
      payload: body.payload,
      headers: { 'content-type': body.contentType, 'idempotency-key': key },
    });
  };
  const objects = async () =>
    (await f.store.forOrganisation(f.s.acme.organisationId).list()).map((o) => o.key);
  const jobs = async (name: string) =>
    (await f.su(`SELECT data->'payload' AS p FROM pgboss.job WHERE name = $1`, [name])).rows.map(
      (r) => r.p,
    );
  const row = (id: string) => f.row('export_imports', { id });

  it('202: stores the zip under the organisation and queues export.scan', async () => {
    const a = await upload(contributor.cookie, zip());
    expect(a.statusCode).toBe(202);
    const { exportImportId, status } = a.json() as { exportImportId: string; status: string };
    expect(status).toBe('scanning');
    const key = `${f.s.acme.organisationId}/exports/${exportImportId}.zip`;
    expect(await objects()).toEqual([key]);
    expect(await row(exportImportId)).toMatchObject({
      status: 'scanning',
      object_key: key,
      uploaded_by: contributor.id,
      size_bytes: String(zip().length),
    });
    expect(await jobs('export.scan')).toEqual([{ exportImportId }]);
  });

  it('the same Idempotency-Key answers the same import, without a second upload', async () => {
    const key = randomUUID();
    const first = (await upload(contributor.cookie, zip(), key)).json();
    const again = await upload(contributor.cookie, zip(), key);
    expect(again.statusCode).toBe(202);
    expect(again.json()).toEqual(first);
    expect(await objects()).toHaveLength(1);
  });

  it('403 for a Reader, with nothing read', async () => {
    expect((await upload(reader.cookie, zip())).statusCode).toBe(403);
    expect(await objects()).toEqual([]);
  });

  it('409 for a connection that is not an export kind, or not active', async () => {
    testFixture.setExportImport(undefined);
    expect((await upload(contributor.cookie, zip())).statusCode).toBe(409);
    testFixture.setExportImport({ label: 'G', mediaTypes: ['application/zip'], maxBytes: MAX });
    await f.su(`UPDATE connections SET state = 'disabled' WHERE connection_id = $1`, [connection]);
    expect((await upload(contributor.cookie, zip())).statusCode).toBe(409);
  });

  it('409 at the caps: one open import per person, three per connection', async () => {
    expect((await upload(contributor.cookie, zip())).statusCode).toBe(202);
    const capped = await upload(contributor.cookie, zip());
    expect(capped.statusCode).toBe(409);
    expect((capped.json() as { detail: string }).detail).toBe(
      'finish or wait for the open import first',
    );
    expect((await upload(other.cookie, zip())).statusCode).toBe(202);
    expect((await upload(admin, zip())).statusCode).toBe(202);
    const fourth = await f.personCookie('acme', 'Contributor');
    expect((await upload(fourth.cookie, zip())).statusCode).toBe(409);
  });

  it('413 past the limit: nothing left in the store and the row failed', async () => {
    const big = Buffer.concat([zip(), Buffer.alloc(MAX, 1)]);
    const a = await upload(contributor.cookie, big);
    expect(a.statusCode).toBe(413);
    expect(await objects()).toEqual([]);
    const { rows } = await f.su(`SELECT status, object_key FROM export_imports`);
    expect(rows).toEqual([{ status: 'failed', object_key: null }]);
  });

  it('422 for a file that does not start with a zip signature; the row failed', async () => {
    const a = await upload(contributor.cookie, Buffer.from('Generated text, not a zip.'));
    expect(a.statusCode).toBe(422);
    expect(await objects()).toEqual([]);
    const { rows } = await f.su(`SELECT status, refused_reason FROM export_imports`);
    expect(rows).toEqual([{ status: 'failed', refused_reason: 'not a zip' }]);
  });

  it('a broken stream leaves the row failed and no object', async () => {
    const body = multipart('export.zip', zip());
    const cut = body.payload.subarray(0, body.payload.length - 20);
    const a = await f.call({
      method: 'POST',
      url: `/v1/connections/${connection}/exports`,
      cookie: contributor.cookie,
      payload: cut,
      headers: { 'content-type': body.contentType, 'idempotency-key': randomUUID() },
    });
    expect(a.statusCode).toBeGreaterThanOrEqual(400);
    expect(await objects()).toEqual([]);
    const { rows } = await f.su(`SELECT status FROM export_imports`);
    expect(rows).toEqual([{ status: 'failed' }]);
  });

  describe('reports and choosing', () => {
    let id: string;
    beforeEach(async () => {
      id = ((await upload(contributor.cookie, zip())).json() as { exportImportId: string })
        .exportImportId;
      await f.su(
        `UPDATE export_imports SET status = 'choosing', projects_found = $2,
           problems = '{"items":[{"conversationId":"c-9","title":"Generated title","reason":"empty"}],"more":0}'
         WHERE id = $1`,
        [id, JSON.stringify([{ scopeId: P1, label: 'Project 00000001', conversations: 1 }])],
      );
    });
    const get = (cookie: string, url = `/v1/exports/${id}`) =>
      f.call({ method: 'GET', url, cookie });
    const choose = (cookie: string, scopeIds: unknown) =>
      f.call({ method: 'PUT', url: `/v1/exports/${id}/projects`, cookie, body: { scopeIds } });

    it('GET answers the uploader and an Admin, 404 to anyone else; never text', async () => {
      const mine = await get(contributor.cookie);
      expect(mine.statusCode).toBe(200);
      expect(mine.json()).toMatchObject({
        exportImportId: id,
        connectionId: connection,
        status: 'choosing',
        projectsFound: [{ scopeId: P1, conversations: 1 }],
        problems: { items: [{ conversationId: 'c-9', title: 'Generated title', reason: 'empty' }] },
        refusedReason: null,
      });
      expect(JSON.stringify(mine.json())).not.toContain('object');
      expect((await get(admin)).statusCode).toBe(200);
      expect((await get(other.cookie)).statusCode).toBe(404);
      expect((await get(reader.cookie)).statusCode).toBe(404);
      const list = await get(contributor.cookie, `/v1/connections/${connection}/exports`);
      expect((list.json() as { imports: { exportImportId: string }[] }).imports).toEqual([
        expect.objectContaining({ exportImportId: id }),
      ]);
      const others = await get(other.cookie, `/v1/connections/${connection}/exports`);
      expect((others.json() as { imports: unknown[] }).imports).toEqual([]);
    });

    it('PUT: 422 for an unknown scope or more than 100; 404 to others', async () => {
      expect((await choose(contributor.cookie, ['project:g-p-unknown'])).statusCode).toBe(422);
      expect((await choose(contributor.cookie, [])).statusCode).toBe(422);
      const many = Array.from({ length: 101 }, (_, i) => `project:g-p-${i}`);
      expect((await choose(contributor.cookie, many)).statusCode).toBe(422);
      expect((await choose(other.cookie, [P1])).statusCode).toBe(404);
      expect((await row(id))!.status).toBe('choosing');
    });

    it('PUT: the projects join the scopes, the import moves to importing and export.import is queued', async () => {
      const a = await choose(contributor.cookie, [P1]);
      expect(a.statusCode).toBe(200);
      expect(await row(id)).toMatchObject({ status: 'importing', projects_chosen: [P1] });
      const conn = await f.row('connections', { connection_id: connection });
      expect(conn!.scopes).toEqual([{ scopeId: P1, kind: 'project', label: 'Project 00000001' }]);
      expect(await jobs('export.import')).toEqual([{ exportImportId: id }]);
      // Only from choosing.
      expect((await choose(contributor.cookie, [P1])).statusCode).toBe(409);
    });

    it('PUT: 404 once the uploader has become a Reader', async () => {
      await f.su(`UPDATE "user" SET role = 'Reader' WHERE id = $1`, [contributor.id]);
      try {
        expect((await choose(contributor.cookie, [P1])).statusCode).toBe(404);
      } finally {
        await f.su(`UPDATE "user" SET role = 'Contributor' WHERE id = $1`, [contributor.id]);
      }
    });
  });
});
