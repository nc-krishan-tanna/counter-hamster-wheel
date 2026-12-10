import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startGarage, type GarageInfo } from '../../../test/garage.ts';
import {
  countingStore,
  createObjectStore,
  objectKeys,
  StorageError,
  type ObjectStore,
  type StorageOperation,
} from '../../src/ingestion/object-store.ts';

/** U13 BR7.2, NFR12.25 (security design, Export reads): ranged reads of a stored export. */
describe('ObjectStore.getRange against Garage', () => {
  let g: GarageInfo;
  let store: ObjectStore;
  const org = randomUUID();
  const bytes = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));

  beforeAll(async () => {
    g = await startGarage();
    store = createObjectStore({
      endpoint: g.endpoint,
      publicUrl: g.endpoint,
      region: g.region,
      bucket: g.bucket,
      accessKeyId: g.accessKeyId,
      secretAccessKey: g.secretAccessKey,
    });
  });
  afterAll(() => g.stop());

  it('returns exactly the bytes asked for, at the start, middle and end', async () => {
    const s = store.forOrganisation(org);
    const key = objectKeys.export(org, randomUUID());
    expect(key).toMatch(new RegExp(`^${org}/exports/[0-9a-f-]{36}\\.zip$`));
    await s.put(key, bytes);
    expect(Buffer.from(await s.getRange(key, 0, 10))).toEqual(bytes.subarray(0, 10));
    expect(Buffer.from(await s.getRange(key, 1000, 1500))).toEqual(bytes.subarray(1000, 2500));
    expect(Buffer.from(await s.getRange(key, 4090, 6))).toEqual(bytes.subarray(4090));
  });

  it('throws for a range past the end, a bad range or a missing object', async () => {
    const s = store.forOrganisation(org);
    const key = objectKeys.export(org, randomUUID());
    await s.put(key, bytes);
    await expect(s.getRange(key, 4090, 7)).rejects.toThrow(/range/);
    await expect(s.getRange(key, 5000, 1)).rejects.toThrow();
    await expect(s.getRange(key, -1, 1)).rejects.toThrow(/range/);
    await expect(s.getRange(key, 0, 0)).rejects.toThrow(/range/);
    await expect(s.getRange(objectKeys.export(org, randomUUID()), 0, 1)).rejects.toMatchObject({
      code: 'not-found',
    });
  });

  it("refuses another organisation's key", async () => {
    await expect(
      store.forOrganisation(org).getRange(objectKeys.export(randomUUID(), randomUUID()), 0, 1),
    ).rejects.toMatchObject({ code: 'key-outside-organisation' });
  });

  it('countingStore counts getRange failures as get', async () => {
    const failing: ObjectStore = {
      forOrganisation: () =>
        ({
          getRange: () => Promise.reject(new StorageError('get')),
        }) as unknown as ReturnType<ObjectStore['forOrganisation']>,
    };
    const seen: StorageOperation[] = [];
    const counted = countingStore(failing, (op) => seen.push(op)).forOrganisation(org);
    await expect(counted.getRange('k', 0, 1)).rejects.toBeInstanceOf(StorageError);
    expect(seen).toEqual(['get']);
  });
});
