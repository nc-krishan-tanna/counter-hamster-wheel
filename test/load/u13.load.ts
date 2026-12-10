/**
 * U13 memory check (NFR4.15; infrastructure design, the `load-u13` CI job). Starts a real worker
 * process (`worker/src/main.ts` with test settings, the fixture connector kind and a local object
 * store) and samples that process's RSS, threads included, every 100 ms:
 *
 * 1. an import alone stays within 320 MB over the RSS before the job, and finishes within 30
 *    minutes, for a 200 MB export of 20,000 made-up conversations holding one 19 MB conversation,
 *    one 19 MB conversation of millions of tiny nodes, a 25 MB conversation (skipped) and one full
 *    of control characters;
 * 2. with four fixture syncs and the same import running, the absolute peak stays at most
 *    `mem_limit - 512 MB - 64 MB`, with `mem_limit` read from the `worker` service in compose.yaml.
 *
 *   npx vitest run --coverage.enabled=false test/load/u13.load.ts
 *
 * The export is built as a stream into a folder this test makes under `test/load/` and removes.
 * A miss fails the test, which fails the `load-u13` CI job and blocks the merge.
 */
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, readFileSync } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { finished } from 'node:stream/promises';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { crc32 } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_EXPORT_BYTES } from '../../db/src/migrations/0021_export_imports.ts';
import { conversation, chat } from '../../connectors/test/chatgpt/export-fixtures.ts';
import { SYSTEM_TOKENS, u8Api, type U8Api } from '../../api/test/ingestion/harness.ts';

const MB = 1024 * 1024;
const CONVERSATIONS = 20_000;
const IMPORT_LIMIT_MS = 30 * 60_000;
const EXPORT_SHARE_MB = 320;
const EXTRACTION_MB = 512;
const MARGIN_MB = 64;
const P1 = 'g-p-loadgenerated0001';
const DAY = Date.UTC(2026, 11, 1, 10) / 1000;
const ROOT = new URL('../../', import.meta.url).pathname;

/** `mem_limit` of the `worker` service in compose.yaml, in MB. */
export function workerMemLimitMb(compose = readFileSync(join(ROOT, 'compose.yaml'), 'utf8')) {
  const lines = compose.split('\n');
  const start = lines.findIndex((l) => /^ {2}worker:\s*$/.test(l));
  for (const line of lines.slice(start + 1)) {
    if (/^ {2}\S/.test(line)) break;
    const m = /^\s+mem_limit:\s*(\d+)([mg])\s*$/.exec(line);
    if (m) return Number(m[1]) * (m[2] === 'g' ? 1024 : 1);
  }
  throw new Error('no mem_limit for the worker service in compose.yaml');
}

const words = 'generated words for a made up conversation about nothing real '.repeat(80);
const textOf = (n: number, length: number) => {
  let t = `Conversation ${n}. `;
  while (t.length < length) t += words;
  return t.slice(0, length);
};

/** The four kinds of awkward conversation, then ordinary ones filling the export to 200 MB. */
function* exportParts(): Generator<string> {
  const big = conversation({
    id: 'c-big',
    title: 'Generated big',
    project: P1,
    messages: [{ role: 'user', parts: [textOf(0, 19 * MB)], time: DAY }],
  });
  yield JSON.stringify(big);
  // Millions of tiny nodes: a long tree of one-letter messages and a field of 5 million zeros.
  const tree = JSON.stringify(
    conversation({
      id: 'c-tiny',
      title: 'Generated tiny nodes',
      project: P1,
      messages: Array.from({ length: 20_000 }, (_, i) => ({
        role: i % 2 ? ('assistant' as const) : ('user' as const),
        parts: ['a'],
        time: DAY + i,
      })),
    }),
  );
  const zeros = Math.floor((19 * MB - tree.length - 20) / 2);
  yield `${tree.slice(0, -1)},"tiny":[${'0,'.repeat(zeros - 1)}0]}`;
  yield JSON.stringify(
    conversation({
      id: 'c-too-large',
      title: 'Generated too large',
      project: P1,
      messages: [{ role: 'user', parts: [textOf(1, 25 * MB)], time: DAY }],
    }),
  );
  let control = '';
  for (let i = 0; i < 200_000; i += 1) control += String.fromCharCode(i % 32);
  yield JSON.stringify(
    conversation({
      id: 'c-control',
      title: 'Generated control characters',
      project: P1,
      messages: [{ role: 'user', parts: [control.repeat(5)], time: DAY }],
    }),
  );
}

/**
 * Writes `conversations.json` as a stream, then the zip around it (one stored entry), so the
 * whole export is never in memory. Answers the zip's path and size.
 */
async function buildExport(dir: string) {
  const jsonPath = join(dir, 'conversations.json');
  const out = createWriteStream(jsonPath);
  let crc = 0;
  let size = 0;
  const write = async (s: string) => {
    const b = Buffer.from(s);
    crc = crc32(b, crc);
    size += b.length;
    if (!out.write(b)) await once(out, 'drain');
  };
  await write('[');
  let n = 0;
  for (const part of exportParts()) {
    await write(n++ === 0 ? part : `,${part}`);
  }
  const ordinary = CONVERSATIONS - n;
  const sample = JSON.stringify(chat('c-00000', P1, { at: DAY, text: 'x' }));
  // Leave 64 KB of room for the zip's own records.
  const each = Math.floor((MAX_EXPORT_BYTES - 64 * 1024 - size - 2) / ordinary) - 1;
  for (let i = 0; i < ordinary; i += 1) {
    const id = `c-${String(i).padStart(5, '0')}`;
    await write(
      `,${JSON.stringify(chat(id, P1, { at: DAY, text: textOf(i, each - sample.length + 1) }))}`,
    );
  }
  await write(']');
  out.end();
  await finished(out);

  const zipPath = join(dir, 'export.zip');
  const zip = createWriteStream(zipPath);
  const name = Buffer.from('conversations.json');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x21, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(size, 18);
  local.writeUInt32LE(size, 22);
  local.writeUInt16LE(name.length, 26);
  zip.write(Buffer.concat([local, name]));
  for await (const chunk of createReadStream(jsonPath))
    if (!zip.write(chunk)) await once(zip, 'drain');
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x21, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(size, 20);
  central.writeUInt32LE(size, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12);
  end.writeUInt32LE(30 + name.length + size, 16);
  zip.end(Buffer.concat([central, name, end]));
  await finished(zip);
  await rm(jsonPath);
  return { path: zipPath, size: (await stat(zipPath)).size };
}

/** RSS of a process in MB (Linux from /proc, otherwise `ps`). */
async function rssMb(pid: number) {
  if (process.platform === 'linux') {
    const m = /VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
    return Number(m?.[1] ?? 0) / 1024;
  }
  const { stdout } = await promisify(execFile)('ps', ['-o', 'rss=', '-p', String(pid)]);
  return Number(stdout.trim()) / 1024;
}

/** Samples every 100 ms until stopped; answers the peak. */
function sampler(pid: number) {
  let peak = 0;
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void rssMb(pid)
      .then((mb) => {
        peak = Math.max(peak, mb);
      })
      .catch(() => {})
      .finally(() => {
        busy = false;
      });
  }, 100);
  return {
    stop() {
      clearInterval(timer);
      return peak;
    },
  };
}

/** The internal routes answer only for the host `api`: the worker reaches them through this. */
async function hostProxy(target: string) {
  const to = new URL(target);
  const server = createServer((req, res) => {
    const forward = request(
      {
        host: to.hostname,
        port: to.port,
        method: req.method,
        path: req.url,
        headers: { ...req.headers, host: 'api' },
      },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    forward.on('error', () => res.destroy());
    req.pipe(forward);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

describe('U13 export memory (NFR4.15)', () => {
  let f: U8Api;
  let proxy: Server;
  let worker: ChildProcess;
  let dir: string;
  let built: { path: string; size: number };
  let contributor: { id: string; cookie: string };
  let tokens: string[];
  const results: Record<string, number> = {};

  beforeAll(async () => {
    f = await u8Api({ garage: true });
    contributor = await f.personCookie('acme', 'Contributor');
    proxy = await hostProxy(f.apiUrl);
    dir = await mkdtemp(join(ROOT, 'test/load/.u13-load-'));
    built = await buildExport(dir);
    expect(built.size).toBeLessThanOrEqual(MAX_EXPORT_BYTES);

    const g = f.garage!;
    tokens = Array.from({ length: 4 }, () => `load-${randomUUID()}`);
    worker = spawn(
      process.execPath,
      ['--import', join(ROOT, 'test/load/u13-preload.ts'), join(ROOT, 'worker/src/main.ts')],
      {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'inherit'],
        env: {
          PATH: process.env.PATH,
          DATABASE_URL_WORKER: f.t.url('ce_worker'),
          PORT: '0',
          API_INTERNAL_URL: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
          SYSTEM_TOKEN_WORKER: SYSTEM_TOKENS.worker,
          MAIL_PROVIDER: 'mailpit',
          MAILPIT_URL: 'http://127.0.0.1:9',
          MAIL_FROM_ADDRESS: 'load@example.org',
          AI_KEY_ENCRYPTION_KEYS: `1:${f.keyring.keys.get(1)!.toString('base64')}`,
          INSTALL_MODE: 'hosted',
          OBJECT_STORE_ENDPOINT: g.endpoint,
          OBJECT_STORE_REGION: g.region,
          OBJECT_STORE_BUCKET: g.bucket,
          OBJECT_STORE_ACCESS_KEY: g.accessKeyId,
          OBJECT_STORE_SECRET_KEY: g.secretAccessKey,
          INGESTION_TEST_CONNECTOR: 'true',
          U13_LOAD_SYNC_TOKENS: tokens.join(','),
        },
      },
    );
    let out = '';
    worker.stdout!.on('data', (c: Buffer) => {
      out = (out + c.toString()).slice(-10_000);
    });
    const deadline = Date.now() + 60_000;
    while (!out.includes('worker ready')) {
      if (Date.now() > deadline || worker.exitCode !== null)
        throw new Error('the worker did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
    // Settle, then the idle RSS is the start of check 1.
    await new Promise((r) => setTimeout(r, 3_000));
  }, 15 * 60_000);

  afterAll(async () => {
    if (worker && worker.exitCode === null) {
      worker.kill('SIGTERM');
      await once(worker, 'exit');
    }
    proxy?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
    await f?.close();
    console.log(JSON.stringify({ u13Load: results }));
  });

  /** A fresh export-only connection with the export stored and chosen: `export.import` queued. */
  async function queueImport() {
    const connection = await f.connection('acme', { account: null, scopes: [] });
    const id = randomUUID();
    const org = f.s.acme.organisationId;
    const key = `${org}/exports/${id}.zip`;
    await f.store.forOrganisation(org).putStream(key, createReadStream(built.path), {
      contentType: 'application/zip',
    });
    await f.su(
      `INSERT INTO export_imports (id, organisation_id, connection_id, uploaded_by, object_key, size_bytes,
                                   status, projects_found)
       VALUES ($1, $2, $3, $4, $5, $6, 'choosing', $7)`,
      [
        id,
        org,
        connection,
        contributor.id,
        key,
        built.size,
        JSON.stringify([{ scopeId: `project:${P1}`, label: 'Load', conversations: CONVERSATIONS }]),
      ],
    );
    const chosen = await f.call({
      method: 'PUT',
      url: `/v1/exports/${id}/projects`,
      cookie: contributor.cookie,
      body: { scopeIds: [`project:${P1}`] },
    });
    expect(chosen.statusCode).toBe(200);
    return id;
  }

  /** Waits for the import to leave `importing`; answers the row and the time taken. */
  async function untilFinished(id: string) {
    const started = Date.now();
    for (;;) {
      const row = await f.row('export_imports', { id });
      if (row && row.status !== 'importing') return { row, ms: Date.now() - started };
      if (Date.now() - started > IMPORT_LIMIT_MS) return { row, ms: Date.now() - started };
      await new Promise((r) => setTimeout(r, 2_000));
    }
  }

  it(
    'check 1: an import alone stays within 320 MB over the start and ends within 30 minutes',
    async () => {
      const before = await rssMb(worker.pid!);
      const s = sampler(worker.pid!);
      const id = await queueImport();
      const { row, ms } = await untilFinished(id);
      const peak = s.stop();
      Object.assign(results, {
        check1BeforeMb: before,
        check1PeakMb: peak,
        check1Minutes: ms / 60_000,
      });
      console.log(JSON.stringify({ check1: { before, peak, minutes: ms / 60_000, row } }));
      expect(row?.status).toBe('done');
      expect(ms).toBeLessThanOrEqual(IMPORT_LIMIT_MS);
      expect(row?.counts).toMatchObject({ conversations: CONVERSATIONS });
      // At least the 25 MB conversation is skipped (too-large).
      expect((row?.counts as { skipped: number }).skipped).toBeGreaterThanOrEqual(1);
      expect(peak - before).toBeLessThanOrEqual(EXPORT_SHARE_MB);
    },
    40 * 60_000,
  );

  it(
    'check 2: with four syncs and the import, the peak stays at most mem_limit - 576 MB',
    async () => {
      const limit = workerMemLimitMb() - EXTRACTION_MB - MARGIN_MB;
      const s = sampler(worker.pid!);
      for (const token of tokens) {
        const connection = await f.connect('acme', token, {
          scopes: [{ scopeId: 'folder-1', kind: 'folder', label: 'Generated folder' }],
        });
        await f.ingestion.requestSync(f.s.acme.organisationId, connection, 'sync-now');
      }
      const id = await queueImport();
      const { row, ms } = await untilFinished(id);
      const peak = s.stop();
      const syncing = await f.su(
        `SELECT count(*)::int AS n FROM sync_runs WHERE trigger <> 'export'`,
      );
      Object.assign(results, {
        check2PeakMb: peak,
        check2LimitMb: limit,
        check2Minutes: ms / 60_000,
      });
      console.log(
        JSON.stringify({
          check2: { peak, limit, minutes: ms / 60_000, syncRuns: syncing.rows[0] },
        }),
      );
      expect(row?.status).toBe('done');
      expect(peak).toBeLessThanOrEqual(limit);
    },
    40 * 60_000,
  );

  it('reads mem_limit from the worker service', () => {
    expect(
      workerMemLimitMb(
        'services:\n  api:\n    mem_limit: 256m\n  worker:\n    image: x\n    mem_limit: 1g\n',
      ),
    ).toBe(1024);
  });
});
