/**
 * An in-memory stand-in for U8's object store in the U19 route tests: the same per-organisation
 * key rule (`<organisationId>/...`), and a switch to make it unreachable. The real store's own
 * behaviour is tested by U8 against Garage.
 */
import type { LogoStore } from '../../src/web-admin/services.ts';

export function memoryLogoStore() {
  const objects = new Map<string, Buffer>();
  const state = { down: false };
  const store: LogoStore = {
    forOrganisation(organisationId) {
      const check = (key: string) => {
        if (state.down) throw Object.assign(new Error('store down'), { code: 'unavailable' });
        if (!key.startsWith(`${organisationId}/`)) throw new Error('key outside the organisation');
      };
      return {
        async put(key, body) {
          check(key);
          objects.set(key, Buffer.from(body));
        },
        async get(key) {
          check(key);
          const found = objects.get(key);
          if (!found) throw Object.assign(new Error('missing'), { code: 'not-found' });
          return found;
        },
        async deleteMany(keys) {
          for (const key of keys) check(key);
          for (const key of keys) objects.delete(key);
          return keys.length;
        },
      };
    },
  };
  return { store, objects, state };
}
