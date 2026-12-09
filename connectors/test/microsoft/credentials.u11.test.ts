import { describe, expect, it } from 'vitest';
import { parseCredentials } from '../../src/microsoft/credentials.ts';
import {
  channelMessageSchema,
  chatSchema,
  deltaPageSchema,
  driveItemSchema,
  transcriptSchema,
  userSchema,
} from '../../src/microsoft/schemas.ts';
import { CLIENT, TENANT } from './fake-microsoft.ts';
import { SECRET, SECRET_MARKER, credentials } from './helpers.ts';

const refusal = (input: Record<string, string>) => {
  try {
    parseCredentials(input);
  } catch (error) {
    return error as Error & { code: string };
  }
  throw new Error('accepted');
};

/** MicrosoftCredentials (BR1.2, NFR5.25). */
describe('credentials', () => {
  it('accepts GUID tenant and client ids and a 1 to 500 character secret', () => {
    expect(parseCredentials(credentials())).toEqual({
      tenantId: TENANT,
      clientId: CLIENT,
      clientSecret: SECRET,
    });
    expect(
      parseCredentials(credentials({ clientSecret: 'x'.repeat(500) })).clientSecret,
    ).toHaveLength(500);
  });

  it('refuses a tenant id that is not a GUID, naming the field and not its value', () => {
    const error = refusal(credentials({ tenantId: `contoso-${SECRET_MARKER}` }));
    expect(error).toMatchObject({ code: 'auth-expired', message: 'the tenant id is not a GUID' });
  });

  it('refuses a client id that is not a GUID', () => {
    expect(refusal(credentials({ clientId: 'abc' }))).toMatchObject({
      code: 'auth-expired',
      message: 'the client id is not a GUID',
    });
  });

  it('refuses an empty, missing or over-long secret without repeating it', () => {
    for (const clientSecret of ['', `${SECRET_MARKER}${'x'.repeat(500)}`]) {
      const error = refusal(credentials({ clientSecret }));
      expect(error).toMatchObject({
        code: 'auth-expired',
        message: 'the client secret must be 1 to 500 characters',
      });
      expect(error.message).not.toContain(SECRET_MARKER);
    }
    expect(refusal({ tenantId: TENANT, clientId: CLIENT })).toMatchObject({ code: 'auth-expired' });
  });
});

/** Answer schemas (NFR12.12): only what U11 reads; a missing required field fails. */
describe('answer schemas', () => {
  it('a drive item and a delta page keep only what U11 reads', () => {
    const item = {
      id: 'i-1',
      name: 'a.docx',
      file: { mimeType: 'text/plain', hashes: { quickXorHash: 'x' } },
      parentReference: { driveId: 'd-1', id: 'p-1', path: '/drive/root:' },
      lastModifiedDateTime: '2026-12-01T09:00:00Z',
      size: 3,
      shared: { scope: 'users' },
      createdBy: { user: { displayName: 'Someone' } },
    };
    const parsed = driveItemSchema.parse(item);
    expect(parsed).not.toHaveProperty('shared');
    expect(parsed).not.toHaveProperty('createdBy');
    expect(parsed.file).toEqual({ mimeType: 'text/plain' });
    expect(deltaPageSchema.parse({ value: [item], '@odata.context': 'x' }).value).toHaveLength(1);
    expect(driveItemSchema.safeParse({ name: 'a' }).success).toBe(false);
  });

  it('a channel message, a chat, a transcript and a user keep only what U11 reads', () => {
    const message = channelMessageSchema.parse({
      id: 'm-1',
      createdDateTime: '2026-12-01T09:00:00Z',
      lastModifiedDateTime: '2026-12-01T09:00:00Z',
      body: { contentType: 'html', content: '<p>x</p>' },
      reactions: [{ reactionType: 'like' }],
      etag: '1',
    });
    expect(message).not.toHaveProperty('reactions');
    expect(channelMessageSchema.safeParse({ id: 'm-1' }).success).toBe(false);

    expect(chatSchema.parse({ id: 'c-1', chatType: 'group', tenantId: 't' })).not.toHaveProperty(
      'tenantId',
    );
    expect(chatSchema.safeParse({ chatType: 'group' }).success).toBe(false);

    const transcript = transcriptSchema.parse({
      id: 't-1',
      meetingId: 'm-1',
      createdDateTime: '2026-12-01T09:00:00Z',
      transcriptContentUrl: 'https://graph.microsoft.com/x',
    });
    expect(transcript).not.toHaveProperty('transcriptContentUrl');
    expect(transcriptSchema.safeParse({ id: 't-1' }).success).toBe(false);

    expect(userSchema.parse({ id: 'u-1', displayName: 'A', jobTitle: 'x' })).not.toHaveProperty(
      'jobTitle',
    );
    expect(userSchema.safeParse({ displayName: 'A' }).success).toBe(false);
  });
});
