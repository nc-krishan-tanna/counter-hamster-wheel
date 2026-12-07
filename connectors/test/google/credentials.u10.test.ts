import { describe, expect, it } from 'vitest';
import { ConnectorError } from '../../src/contract.ts';
import { parseCredentials } from '../../src/google/credentials.ts';
import {
  changeListSchema,
  directoryUserSchema,
  driveFileSchema,
  transcriptListSchema,
} from '../../src/google/schemas.ts';
import { ADMIN, KEYS, credentials, serviceAccountKey } from './helpers.ts';

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ConnectorError);
    return error as ConnectorError;
  }
  throw new Error('expected a refusal');
};

/** GoogleCredentials (BR1.2, BR1.3, NFR5.13, NFR5.17). */
describe('parseCredentials', () => {
  it('parses a valid key and email', () => {
    expect(parseCredentials(credentials())).toEqual({
      clientEmail: 'reader@generated-project.iam.example.invalid',
      privateKey: KEYS.privateKey,
      privateKeyId: 'generated-key-1',
      adminEmail: ADMIN,
    });
  });

  const key = JSON.parse(serviceAccountKey()) as Record<string, unknown>;
  const without = (field: string) =>
    JSON.stringify({ ...key, client_email: 'SECRET-VALUE@example.invalid', [field]: undefined });

  it.each([
    ['not JSON', 'SECRET-VALUE not json'],
    ['without type', without('type')],
    [
      'of another type',
      JSON.stringify({ ...key, type: 'authorized_user', client_id: 'SECRET-VALUE' }),
    ],
    ['without client_email', without('client_email')],
    ['without private_key', without('private_key')],
    ['without private_key_id', without('private_key_id')],
    [
      'over 10,000 characters',
      serviceAccountKey({ extra: { pad: `SECRET-VALUE${'x'.repeat(10_000)}` } }),
    ],
  ])('refuses a key %s with auth-expired, without the value', (_, serviceAccountKey) => {
    const e = refusal(() => parseCredentials({ serviceAccountKey, adminEmail: ADMIN }));
    expect(e.code).toBe('auth-expired');
    expect(e.message).toBe('the key file is not a Google service account key');
    expect(e.message).not.toContain('SECRET-VALUE');
  });

  it.each([
    ['not an email', 'SECRET-VALUE'],
    ['over 254 characters', `${'a'.repeat(250)}@example-one.test`],
    ['missing', undefined],
  ])('refuses an admin email that is %s', (_, adminEmail) => {
    const e = refusal(() =>
      parseCredentials({
        serviceAccountKey: serviceAccountKey(),
        ...(adminEmail === undefined ? {} : { adminEmail }),
      }),
    );
    expect(e.code).toBe('auth-expired');
    expect(e.message).toBe('the admin email is not valid');
    expect(e.message).not.toContain('SECRET-VALUE');
  });
});

/** Answer schemas hold only the fields U10 reads (NFR5.17). */
describe('answer schemas', () => {
  const file = {
    kind: 'drive#file',
    id: 'file-1',
    name: 'Generated',
    mimeType: 'text/plain',
    parents: ['folder-1'],
    trashed: false,
    modifiedTime: '2026-12-01T09:00:00.000Z',
    webViewLink: 'https://drive.example.invalid/file-1',
    lastModifyingUser: { displayName: 'Generated Person', emailAddress: 'p@example-one.test' },
    size: '42',
    capabilities: { canEdit: true },
  };

  it('parses a Drive file to the DriveFileView fields', () => {
    expect(driveFileSchema.parse(file)).toEqual({
      fileId: 'file-1',
      name: 'Generated',
      mimeType: 'text/plain',
      parents: ['folder-1'],
      trashed: false,
      modifiedTime: '2026-12-01T09:00:00.000Z',
      webViewLink: 'https://drive.example.invalid/file-1',
      lastModifyingUser: 'Generated Person',
      size: 42,
    });
    expect(driveFileSchema.safeParse({ ...file, id: undefined }).success).toBe(false);
  });

  it('parses a change page, dropping unknown fields', () => {
    const parsed = changeListSchema.parse({
      kind: 'drive#changeList',
      changes: [
        { kind: 'drive#change', fileId: 'file-1', removed: false, file, time: 'x' },
        { kind: 'drive#change', fileId: 'file-2', removed: true },
      ],
      newStartPageToken: '9',
    });
    expect(parsed.changes[0]).toEqual({
      fileId: 'file-1',
      removed: false,
      file: driveFileSchema.parse(file),
    });
    expect(parsed.changes[1]).toEqual({ fileId: 'file-2', removed: true });
    expect(parsed.newStartPageToken).toBe('9');
    expect(changeListSchema.safeParse({ changes: [{ removed: true }] }).success).toBe(false);
  });

  it('parses a transcript list and a Directory user', () => {
    expect(
      transcriptListSchema.parse({
        transcripts: [
          {
            name: 'conferenceRecords/c1/transcripts/t1',
            state: 'FILE_GENERATED',
            startTime: 'x',
            docsDestination: { document: 'doc-9', exportUri: 'https://docs.example.invalid/doc-9' },
          },
        ],
      }),
    ).toEqual({
      transcripts: [
        { name: 'conferenceRecords/c1/transcripts/t1', state: 'FILE_GENERATED', document: 'doc-9' },
      ],
    });
    expect(transcriptListSchema.safeParse({ transcripts: [{ state: 'ENDED' }] }).success).toBe(
      false,
    );
    expect(
      directoryUserSchema.parse({
        kind: 'admin#directory#user',
        primaryEmail: 'p@example-one.test',
        name: { fullName: 'Generated Person', givenName: 'Generated' },
        suspended: false,
        isAdmin: true,
      }),
    ).toEqual({
      primaryEmail: 'p@example-one.test',
      fullName: 'Generated Person',
      suspended: false,
    });
    expect(directoryUserSchema.safeParse({ name: {} }).success).toBe(false);
  });
});
