/**
 * Shared test helpers for U10: a service-account key generated at test start (nothing secret is
 * committed, NFR11.2), credentials around it, a call context over the fake Google, a fake clock,
 * and a made-up Workspace (`example-one.test`, with `other.example` for outsiders).
 */
import { generateKeyPairSync } from 'node:crypto';
import { vi } from 'vitest';
import type { CallContext, ScopeSelection } from '../../src/contract.ts';
import { DOMAIN, FakeGoogle, MIME, OUTSIDE_DOMAIN } from './fake-google.ts';

export const KEY_MARKER = 'U10-KEY-MARKER';
export const CONTENT_MARKER = 'U10-MARKER-DO-NOT-LEAK';
export const NOW = new Date('2026-12-07T10:00:00.000Z');

export const keyPair = () =>
  generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
/** One key pair per test file. */
export const KEYS = keyPair();

export const at = (local: string, domain = DOMAIN) => `${local}@${domain}`;
export const ADMIN = at('admin');
export const ALICE = at('alice');
export const BOB = at('bob');
export const CAROL = at('carol');
export const DAVE = at('dave');
export const EVE = at('eve', OUTSIDE_DOMAIN);

export function serviceAccountKey(
  o: { privateKey?: string; kid?: string; email?: string; extra?: object } = {},
) {
  return JSON.stringify({
    type: 'service_account',
    project_id: 'generated-project',
    private_key_id: o.kid ?? 'generated-key-1',
    private_key: o.privateKey ?? KEYS.privateKey,
    client_email: o.email ?? 'reader@generated-project.iam.example.invalid',
    client_id: '100000000000000000001',
    token_uri: 'https://oauth2.googleapis.com/token',
    ...o.extra,
  });
}

export const credentials = (
  o: Parameters<typeof serviceAccountKey>[0] & { admin?: string } = {},
) => ({
  serviceAccountKey: serviceAccountKey(o),
  adminEmail: o.admin ?? ADMIN,
});

/** A key whose email and key id carry the key marker (NFR5.13 leak tests). */
export const markedCredentials = () =>
  credentials({
    email: `reader-${KEY_MARKER}@generated-project.iam.example.invalid`,
    kid: `kid-${KEY_MARKER}`,
  });

export const ctxOf = (fake: FakeGoogle, signal = new AbortController().signal): CallContext => ({
  fetch: fake.fetch,
  signal,
});

/** Only `Date` is faked, so promises and streams run as usual. */
export function useFakeClock(now = NOW) {
  vi.useFakeTimers({ toFake: ['Date'], now });
}
export const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

export const folderScope = (id: string): ScopeSelection => ({
  scopeId: `folder:${id}`,
  kind: 'folder',
  label: `Folder ${id}`,
});
export const driveScope = (id: string): ScopeSelection => ({
  scopeId: `drive:${id}`,
  kind: 'folder',
  label: `Shared drive ${id}`,
});
export const personScope = (email: string): ScopeSelection => ({
  scopeId: `person:${email}`,
  kind: 'meeting',
  label: email,
});
export const groupScope = (email: string): ScopeSelection => ({
  scopeId: `group:${email}`,
  kind: 'meeting',
  label: `Group ${email}`,
});

/**
 * The made-up Workspace most tests start from:
 * - people: admin (super admin), alice, bob, carol (suspended), dave; eve is outside it.
 * - groups: team (alice, bob, nested sub), sub (dave, eve).
 * - folders: `f-alice` (alice, shared with admin) with `f-alice-sub` inside; `f-bob` (bob);
 *   `f-policies` (admin); `f-eve` (eve, shared with admin).
 * - shared drive `d-eng`: eve (organiser, outside), bob (organiser), dave (reader).
 * - files: a Doc two levels down in alice's folder, a Sheet, a PDF, a shortcut, a file outside
 *   every folder, a text file in bob's folder and a Markdown file in the shared drive.
 */
export function world(o: { marker?: string } = {}) {
  const mark = o.marker ? ` ${o.marker}` : '';
  const fake = new FakeGoogle(KEYS.publicKey);
  fake
    .user({ email: ADMIN, name: 'Generated Admin', superAdmin: true })
    .user({ email: ALICE, name: 'Alice Generated' })
    .user({ email: BOB, name: 'Bob Generated' })
    .user({ email: CAROL, name: 'Carol Generated', suspended: true })
    .user({ email: DAVE, name: 'Dave Generated' })
    .user({ email: EVE, name: 'Eve Outsider' })
    .group({ email: at('team'), name: 'Team', members: [ALICE, BOB, at('sub')] })
    .group({ email: at('sub'), name: 'Sub', members: [DAVE, EVE] })
    .drive({
      id: 'd-eng',
      name: `Engineering${mark}`,
      members: [
        { email: EVE, role: 'organizer' },
        { email: BOB, role: 'organizer' },
        { email: DAVE, role: 'reader' },
      ],
    })
    .file({
      id: 'f-alice',
      name: `Alice notes${mark}`,
      mimeType: MIME.folder,
      owner: ALICE,
      sharedWith: [ADMIN],
    })
    .file({
      id: 'f-alice-sub',
      name: 'Sub',
      mimeType: MIME.folder,
      owner: ALICE,
      parents: ['f-alice'],
    })
    .file({
      id: 'f-bob',
      name: 'Bob folder',
      mimeType: MIME.folder,
      owner: BOB,
      sharedWith: [ADMIN],
    })
    .file({ id: 'f-policies', name: 'Policies', mimeType: MIME.folder, owner: ADMIN })
    .file({
      id: 'f-eve',
      name: 'Eve folder',
      mimeType: MIME.folder,
      owner: EVE,
      sharedWith: [ADMIN],
    })
    .file({
      id: 'doc-1',
      name: `Generated doc${mark}`,
      mimeType: MIME.doc,
      owner: ALICE,
      parents: ['f-alice-sub'],
      text: `Generated doc text${mark}`,
      lastModifyingUser: 'Alice Generated',
    })
    .file({
      id: 'sheet-1',
      name: 'Generated sheet',
      mimeType: MIME.sheet,
      owner: ALICE,
      parents: ['f-alice'],
      sheets: [
        {
          title: 'One',
          values: [
            ['a', 'b'],
            ['c', `d${mark}`],
          ],
        },
        { title: 'Two', values: [['e']] },
        { title: "Th'ree", values: [] },
      ],
    })
    .file({
      id: 'pdf-1',
      name: 'Generated pdf',
      mimeType: MIME.pdf,
      owner: ALICE,
      parents: ['f-alice'],
    })
    .file({
      id: 'short-1',
      name: 'Shortcut',
      mimeType: MIME.shortcut,
      owner: ALICE,
      parents: ['f-alice'],
    })
    .file({ id: 'loose-1', name: 'Loose', mimeType: MIME.doc, owner: ALICE, text: 'loose' })
    .file({
      id: 'txt-1',
      name: 'notes.txt',
      mimeType: 'text/plain',
      owner: BOB,
      parents: ['f-bob'],
      bytes: new TextEncoder().encode(`Generated text file${mark}`),
    })
    .file({
      id: 'md-1',
      name: 'readme.md',
      mimeType: 'text/markdown',
      owner: BOB,
      parents: ['d-eng'],
      driveId: 'd-eng',
      bytes: new TextEncoder().encode(`# Generated${mark}`),
    });
  return fake;
}
