import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Job } from '@ce/api/jobs/job-queue';
import {
  multipart,
  u8Api,
  SYSTEM_TOKENS,
  type U8Api,
} from '../../../api/test/ingestion/harness.ts';
import { createIngestionApiClient } from '../../src/ingestion/api-client.ts';
import { createUploadHandler, type UploadHandlerDeps } from '../../src/ingestion/upload-handler.ts';

const fixture = (name: string) =>
  readFileSync(new URL(`../../../test/fixtures/u8/${name}`, import.meta.url));

/**
 * A stand-in for `ce-extract` (unit-test instructions, Mocking): the real tool is a Linux build.
 * It follows the tool's interface (input and output path, one JSON line) and acts on the input:
 * `HANG` never finishes, `UNREADABLE:<reason>` is unreadable, `GARBAGE` writes no JSON, `ENV`
 * answers with its environment, folder and arguments, a PDF answers fixed text, anything else
 * answers itself.
 */
const STUB = `
const fs = require('node:fs');
const path = require('node:path');
const [input, output] = process.argv.slice(2);
const s = fs.readFileSync(input).toString('utf8');
let answer;
if (s.startsWith('HANG')) { setInterval(() => {}, 1000); return; }
if (s.startsWith('GARBAGE')) { fs.writeFileSync(output, 'not json\\n'); process.exit(0); }
if (s.startsWith('UNREADABLE:')) answer = { ok: false, reason: s.slice(11).trim() };
else if (s.startsWith('ENV')) answer = { ok: true, text: JSON.stringify({
  env: process.env, cwd: process.cwd(), args: process.argv.slice(2),
  files: fs.readdirSync(path.dirname(input)) }) };
else if (s.startsWith('%PDF')) answer = { ok: true,
  text: 'Generated fixture for U8 upload tests.\\r\\nRefunds over one hundred pounds need a second approver.' };
else answer = { ok: true, text: s };
fs.writeFileSync(output, JSON.stringify(answer) + '\\n', { flag: 'wx' });
`;

/** W8 steps 4 and 5 (BR5.3, BR5.4, BR6.1; NFR5.8, NFR10.3): `upload.process` in the worker. */
describe('upload.process', () => {
  let f: U8Api;
  let contributor: { id: string; cookie: string };
  let stub: string;
  let scratchRoot: string;
  let stubDir: string;

  beforeAll(async () => {
    f = await u8Api();
    contributor = await f.personCookie('acme', 'Contributor');
    stubDir = mkdtempSync(join(tmpdir(), 'ce-extract-stub-'));
    stub = join(stubDir, 'ce-extract');
    await writeFile(stub, `#!${process.execPath}\n${STUB}`);
    chmodSync(stub, 0o755);
  });
  afterAll(async () => {
    rmSync(stubDir, { recursive: true, force: true });
    await f.close();
  });
  beforeEach(async () => {
    await f.resetIngestion();
    await f.setPolicy('acme', 'keep-raw-admin-only');
    scratchRoot = mkdtempSync(join(tmpdir(), 'ce-scratch-'));
  });

  const org = () => f.s.acme.organisationId;
  const upload = async (filename: string, bytes: Buffer | string) => {
    const body = multipart(filename, bytes);
    const res = await f.call({
      method: 'POST',
      url: '/v1/uploads',
      cookie: contributor.cookie,
      payload: body.payload,
      headers: { 'content-type': body.contentType, 'idempotency-key': randomUUID() },
    });
    if (res.statusCode !== 202) throw new Error(`upload ${res.statusCode} ${res.body}`);
    return res.json().sourceDocumentId as string;
  };
  const job = (sourceDocumentId: string, attempts = 1): Job => ({
    jobId: `upload.process/${randomUUID()}`,
    organisationId: org(),
    type: 'upload.process',
    version: 1,
    payload: { sourceDocumentId },
    attempts,
    maxAttempts: 3,
    createdAt: new Date(),
    runAfter: new Date(),
  });
  const handler = (over: Partial<UploadHandlerDeps> = {}) =>
    createUploadHandler({
      api: createIngestionApiClient({
        apiUrl: f.apiUrl,
        systemToken: SYSTEM_TOKENS.worker,
        host: 'api',
      }),
      store: f.store,
      extractBinary: stub,
      scratchRoot,
      ...over,
    });
  const doc = (id: string) => f.row('source_documents', { source_document_id: id });
  const versions = async (id: string) =>
    (
      await f.su(
        `SELECT * FROM source_document_versions WHERE source_document_id = $1 ORDER BY version_number`,
        [id],
      )
    ).rows;
  const exists = async (key: string) =>
    (await f.store.forOrganisation(org()).list(key)).some((o) => o.key === key);

  describe('outcome', () => {
    it('a PDF becomes active with version 1, its text stored, and one content.changed', async () => {
      const id = await upload('sample.pdf', fixture('sample.pdf'));
      await handler()(job(id));
      expect(await doc(id)).toMatchObject({ status: 'active', current_version: 1 });
      const [v] = await versions(id);
      expect(v).toMatchObject({ version_number: 1, text_ref: `${org()}/docs/${id}/1/text` });
      const text = await f.store.forOrganisation(org()).get(v!.text_ref as string);
      expect(text.toString('utf8')).toBe(
        'Generated fixture for U8 upload tests.\nRefunds over one hundred pounds need a second approver.',
      );
      expect((v!.excerpt_index as unknown[]).length).toBe(1);
      const jobs = await f.jobs('content.changed');
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({
        key: `${id}:${v!.content_hash as string}`,
        payload: {
          sourceDocumentId: id,
          connectionId: await f.uploadConnection('acme'),
          contentHash: v!.content_hash,
        },
      });
    });

    it('running the job again changes nothing', async () => {
      const id = await upload('sample.txt', fixture('sample.txt'));
      await handler()(job(id));
      await handler()(job(id));
      expect(await versions(id)).toHaveLength(1);
      expect(await f.jobs('content.changed')).toHaveLength(1);
    });

    it('an unreadable file becomes unreadable with its reason, its file is deleted, and the uploader is told', async () => {
      const id = await upload('notes.txt', 'UNREADABLE:password-protected');
      await handler()(job(id));
      expect(await doc(id)).toMatchObject({
        status: 'unreadable',
        unreadable_reason: 'password-protected',
        upload_object_ref: null,
        current_version: null,
      });
      expect(await exists(`${org()}/uploads/${id}`)).toBe(false);
      expect(await versions(id)).toEqual([]);
      expect(await f.jobs('content.changed')).toEqual([]);
      const told = await f.notifications({ recipientId: contributor.id });
      expect(told.map((n) => [n.kind, n.subjectId])).toEqual([['upload-unreadable', id]]);
      const status = await f.call({ url: `/v1/uploads/${id}`, cookie: contributor.cookie });
      expect(status.json()).toMatchObject({
        status: 'unreadable',
        unreadableReason: 'password-protected',
      });
    });

    it('text that is blank once normalised is no-text', async () => {
      const id = await upload('blank.txt', ' \n\n \t');
      await handler()(job(id));
      expect(await doc(id)).toMatchObject({ status: 'unreadable', unreadable_reason: 'no-text' });
    });

    it('an answer that is not the JSON line is damaged', async () => {
      const id = await upload('notes.txt', 'GARBAGE');
      await handler()(job(id));
      expect(await doc(id)).toMatchObject({ status: 'unreadable', unreadable_reason: 'damaged' });
    });

    it('a file missing from the store is damaged', async () => {
      const id = await upload('notes.txt', 'Generated text that goes missing.');
      await f.store.forOrganisation(org()).delete(`${org()}/uploads/${id}`);
      await handler()(job(id));
      expect(await doc(id)).toMatchObject({ status: 'unreadable', unreadable_reason: 'damaged' });
    });
  });

  describe('policy', () => {
    it('under keep the file becomes version 1’s raw reference and stays', async () => {
      const id = await upload('sample.md', fixture('sample.md'));
      await handler()(job(id));
      const key = `${org()}/uploads/${id}`;
      expect((await versions(id))[0]).toMatchObject({
        raw_content_ref: key,
        text_expires_at: null,
      });
      expect(await doc(id)).toMatchObject({ upload_object_ref: key });
      expect(await exists(key)).toBe(true);
    });

    it('under discard the file is deleted once the text is stored, and the text expires in 7 days', async () => {
      await f.setPolicy('acme', 'discard-raw-keep-excerpt');
      const id = await upload('sample.md', fixture('sample.md'));
      await handler()(job(id));
      const [v] = await versions(id);
      expect(v).toMatchObject({ raw_content_ref: null, text_ref: `${org()}/docs/${id}/1/text` });
      const days =
        ((v!.text_expires_at as Date).getTime() - (v!.stored_at as Date).getTime()) / 86_400_000;
      expect(Math.round(days)).toBe(7);
      expect(await doc(id)).toMatchObject({ status: 'active', upload_object_ref: null });
      expect(await exists(`${org()}/uploads/${id}`)).toBe(false);
      expect(await exists(`${org()}/docs/${id}/1/text`)).toBe(true);
    });
  });

  describe('robustness', () => {
    it('spawns the tool with an empty environment in a scratch folder that is gone afterwards', async () => {
      const id = await upload('env.txt', 'ENV');
      await handler()(job(id));
      const [v] = await versions(id);
      const seen = JSON.parse(
        (await f.store.forOrganisation(org()).get(v!.text_ref as string)).toString('utf8'),
      ) as { env: Record<string, string>; cwd: string; args: string[]; files: string[] };
      // macOS itself adds `__CF_USER_TEXT_ENCODING` to every process; nothing of the worker's.
      expect(Object.keys(seen.env).filter((k) => !k.startsWith('__CF_'))).toEqual([]);
      expect(seen.files).toEqual(['input']);
      expect(seen.args).toEqual([join(seen.cwd, 'input'), join(seen.cwd, 'output.json')]);
      expect(seen.cwd.startsWith(scratchRoot) || seen.cwd.includes('ce-scratch-')).toBe(true);
      expect(existsSync(seen.cwd)).toBe(false);
      expect(readdirSync(scratchRoot)).toEqual([]);
    });

    it('kills the tool at the time limit and marks the upload damaged', async () => {
      const id = await upload('hang.txt', 'HANG');
      const started = Date.now();
      await handler({ killAfterMs: 300 })(job(id));
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(await doc(id)).toMatchObject({ status: 'unreadable', unreadable_reason: 'damaged' });
      expect(readdirSync(scratchRoot)).toEqual([]);
    });

    it('skips an upload that is no longer processing', async () => {
      const id = await upload('sample.txt', fixture('sample.txt'));
      await handler()(job(id));
      await f.su(`UPDATE source_documents SET title = 'Renamed' WHERE source_document_id = $1`, [
        id,
      ]);
      await handler({ extractBinary: '/nonexistent/ce-extract' })(job(id));
      expect(await doc(id)).toMatchObject({ status: 'active', title: 'Renamed' });
    });
  });
});
