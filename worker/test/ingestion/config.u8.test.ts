import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MissingEnvError } from '@ce/db/config';
import { ingestionConfig } from '../../src/config.ts';

/** Infrastructure design, New settings (NFR5.2: names only, never values). */
describe('worker ingestion configuration', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ce-config-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const base = {
    OBJECT_STORE_ENDPOINT: 'http://garage:3900',
    OBJECT_STORE_REGION: 'garage',
    OBJECT_STORE_BUCKET: 'context-engine',
    OBJECT_STORE_ACCESS_KEY: 'generated-access',
    OBJECT_STORE_SECRET_KEY: 'generated-secret',
    AI_KEY_ENCRYPTION_KEYS: '1:generated',
  };

  const without = (...names: (keyof typeof base)[]) =>
    Object.fromEntries(
      Object.entries(base).filter(([k]) => !names.includes(k as keyof typeof base)),
    );

  it('reads the key pair, with defaults for the concurrency settings (upload 1)', () => {
    expect(ingestionConfig(base)).toEqual({
      objectStore: {
        endpoint: 'http://garage:3900',
        publicUrl: 'http://garage:3900',
        region: 'garage',
        bucket: 'context-engine',
        accessKeyId: 'generated-access',
        secretAccessKey: 'generated-secret',
      },
      syncConcurrency: 4,
      uploadConcurrency: 1,
      listenerSlots: 4,
      pageSize: 100,
      extractBinary: '/usr/local/bin/ce-extract',
    });
  });

  it('reads the credentials file when it is set, in place of the key pair', () => {
    const file = join(dir, 'credentials.json');
    writeFileSync(
      file,
      JSON.stringify({ accessKeyId: 'file-access', secretAccessKey: 'file-secret' }),
    );
    const rest = without('OBJECT_STORE_ACCESS_KEY', 'OBJECT_STORE_SECRET_KEY');
    expect(
      ingestionConfig({ ...rest, OBJECT_STORE_CREDENTIALS_FILE: file }).objectStore,
    ).toMatchObject({ accessKeyId: 'file-access', secretAccessKey: 'file-secret' });
  });

  it('a missing object-store setting stops start-up naming the key, never a value', () => {
    const rest = without('OBJECT_STORE_ENDPOINT', 'OBJECT_STORE_SECRET_KEY');
    let error: unknown;
    try {
      ingestionConfig(rest);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(MissingEnvError);
    expect((error as MissingEnvError).missing).toEqual([
      'OBJECT_STORE_ENDPOINT',
      'OBJECT_STORE_SECRET_KEY',
    ]);
    expect(String(error)).not.toContain('generated-access');
  });

  it('an unreadable credentials file names the setting', () => {
    const rest = without('OBJECT_STORE_ACCESS_KEY', 'OBJECT_STORE_SECRET_KEY');
    expect(() =>
      ingestionConfig({ ...rest, OBJECT_STORE_CREDENTIALS_FILE: join(dir, 'missing.json') }),
    ).toThrow(/OBJECT_STORE_CREDENTIALS_FILE/);
  });

  it('reads the concurrency settings and refuses one that is not a positive whole number', () => {
    expect(
      ingestionConfig({
        ...base,
        INGESTION_SYNC_CONCURRENCY: '2',
        INGESTION_UPLOAD_CONCURRENCY: '3',
        INGESTION_LISTENER_SLOTS: '5',
        INGESTION_PAGE_SIZE: '50',
      }),
    ).toMatchObject({ syncConcurrency: 2, uploadConcurrency: 3, listenerSlots: 5, pageSize: 50 });
    expect(() => ingestionConfig({ ...base, INGESTION_UPLOAD_CONCURRENCY: 'zero' })).toThrow(
      /INGESTION_UPLOAD_CONCURRENCY/,
    );
  });
});
