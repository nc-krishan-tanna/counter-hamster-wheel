/**
 * U8 `garage-init` (infrastructure specification, First start; review follow-up "Garage
 * container"): run once after `garage` is healthy, from the `migrate` image (which has Node).
 * Through Garage's admin HTTP API (v2) it applies the single-node layout, creates the bucket,
 * creates one access key and grants it read and write on that bucket only, then writes the key to
 * `/run/garage-init/credentials.json` as uid 1000 (the `node` user of `api` and `worker`), mode
 * 0400. Re-running changes nothing. Neither the admin token nor the key is ever printed.
 */
import { chmodSync, chownSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface GarageCredentials {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface InitOptions {
  adminUrl: string;
  adminToken: string;
  bucket: string;
  keyName: string;
  /** Capacity given to the single node, in bytes (the layout needs one; it is not a quota). */
  capacity?: number;
}

/** A failed admin call names the call and the status only, never a body that could hold a key. */
export class GarageInitError extends Error {}

async function admin<T>(o: InitOptions, call: string, body?: object, query = ''): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${o.adminUrl}/v2/${call}${query}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        authorization: `Bearer ${o.adminToken}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new GarageInitError(`garage-init: ${call} unreachable`);
  }
  if (!res.ok) throw new GarageInitError(`garage-init: ${call} answered ${res.status}`);
  return (await res.json()) as T;
}

/** Applies the layout, then makes sure the bucket, the key and the key's grant exist. Idempotent. */
export async function initGarage(o: InitOptions): Promise<GarageCredentials> {
  const layout = await admin<{ version: number; roles: unknown[] }>(o, 'GetClusterLayout');
  if (layout.roles.length === 0) {
    const status = await admin<{ nodes: { id: string }[] }>(o, 'GetClusterStatus');
    const node = status.nodes[0];
    if (!node) throw new GarageInitError('garage-init: no Garage node is up');
    await admin(o, 'UpdateClusterLayout', {
      roles: [{ id: node.id, zone: 'dc1', capacity: o.capacity ?? 100_000_000_000, tags: [] }],
    });
    await admin(o, 'ApplyClusterLayout', { version: layout.version + 1 });
  }

  let bucketId: string;
  try {
    bucketId = (
      await admin<{ id: string }>(
        o,
        'GetBucketInfo',
        undefined,
        `?globalAlias=${encodeURIComponent(o.bucket)}`,
      )
    ).id;
  } catch {
    bucketId = (await admin<{ id: string }>(o, 'CreateBucket', { globalAlias: o.bucket })).id;
  }

  const keys = await admin<{ id: string; name: string }[]>(o, 'ListKeys');
  const existing = keys.find((k) => k.name === o.keyName);
  const key = existing
    ? await admin<GarageCredentials>(
        o,
        'GetKeyInfo',
        undefined,
        `?id=${encodeURIComponent(existing.id)}&showSecretKey=true`,
      )
    : await admin<GarageCredentials>(o, 'CreateKey', { name: o.keyName });

  // Read and write on this bucket only; never owner, never bucket creation.
  await admin(o, 'AllowBucketKey', {
    bucketId,
    accessKeyId: key.accessKeyId,
    permissions: { read: true, write: true, owner: false },
  });
  return { accessKeyId: key.accessKeyId, secretAccessKey: key.secretAccessKey };
}

/** Writes the key for `api` and `worker`: owner `uid`, mode 0400; unchanged content is left as it is. */
export function writeCredentials(path: string, creds: GarageCredentials, uid = 1000) {
  const content = `${JSON.stringify(creds)}\n`;
  if (existsSync(path) && readFileSync(path, 'utf8') === content) return;
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) chmodSync(path, 0o600);
  writeFileSync(path, content, { mode: 0o400 });
  chmodSync(path, 0o400);
  // Running as root in the init container; a non-root test run keeps its own ownership.
  if (process.getuid?.() === 0) chownSync(path, uid, uid);
}

if (import.meta.main) {
  const adminToken = process.env.GARAGE_ADMIN_TOKEN;
  if (!adminToken) {
    console.error('garage-init: missing GARAGE_ADMIN_TOKEN');
    process.exit(1);
  }
  const path = process.env.OBJECT_STORE_CREDENTIALS_FILE || '/run/garage-init/credentials.json';
  initGarage({
    adminUrl: process.env.GARAGE_ADMIN_URL || 'http://garage:3903',
    adminToken,
    bucket: process.env.OBJECT_STORE_BUCKET || 'context-engine',
    keyName: 'context-engine',
  }).then(
    (creds) => {
      writeCredentials(path, creds);
      console.log('garage-init: layout, bucket and key ready');
      process.exit(0);
    },
    (error: unknown) => {
      console.error(error instanceof GarageInitError ? error.message : 'garage-init failed');
      process.exit(1);
    },
  );
}
