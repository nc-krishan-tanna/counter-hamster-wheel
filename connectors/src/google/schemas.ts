/**
 * The Google answer shapes U10 reads (NFR5.17): each holds only the fields U10 uses, and unknown
 * fields are dropped. An answer that fails its schema becomes `unavailable` (client.ts).
 */
import { z } from 'zod';

/** Google's own file types U10 treats specially (BR2.4, BR4.1, BR4.2). */
export const MIME_FOLDER = 'application/vnd.google-apps.folder';
export const MIME_SHORTCUT = 'application/vnd.google-apps.shortcut';
export const MIME_DOC = 'application/vnd.google-apps.document';
export const MIME_SLIDES = 'application/vnd.google-apps.presentation';
export const MIME_SHEET = 'application/vnd.google-apps.spreadsheet';

/** DriveFileView (entities.md). */
export const driveFileSchema = z
  .object({
    id: z.string().min(1).max(400),
    name: z.string(),
    mimeType: z.string().max(255),
    parents: z.array(z.string()).optional(),
    driveId: z.string().optional(),
    webViewLink: z.string().optional(),
    lastModifyingUser: z.object({ displayName: z.string().optional() }).optional(),
    owners: z.array(z.object({ emailAddress: z.string().optional() })).optional(),
    modifiedTime: z.string(),
    trashed: z.boolean().default(false),
    size: z.string().regex(/^\d+$/).optional(),
  })
  .transform(({ id, lastModifyingUser, owners, size, ...rest }) => ({
    fileId: id,
    ...rest,
    ...(lastModifyingUser?.displayName ? { lastModifyingUser: lastModifyingUser.displayName } : {}),
    ...(owners?.[0]?.emailAddress ? { owner: owners[0].emailAddress.toLowerCase() } : {}),
    ...(size !== undefined ? { size: Number(size) } : {}),
  }));
export type DriveFileView = z.infer<typeof driveFileSchema>;

export const fileListSchema = z.object({
  files: z.array(driveFileSchema).default([]),
  nextPageToken: z.string().optional(),
});

/** Only what the ancestry walk needs (BR2.3). */
export const parentsSchema = z.object({ parents: z.array(z.string()).optional() });

export const changeListSchema = z.object({
  changes: z
    .array(
      z.object({
        fileId: z.string().min(1).max(400),
        removed: z.boolean().default(false),
        file: driveFileSchema.optional(),
      }),
    )
    .default([]),
  nextPageToken: z.string().optional(),
  newStartPageToken: z.string().optional(),
});

export const startPageTokenSchema = z.object({ startPageToken: z.string().min(1).max(200) });
export const channelSchema = z.object({
  resourceId: z.string().min(1).max(200),
  expiration: z.string().regex(/^\d+$/).optional(),
});

export const driveListSchema = z.object({
  drives: z.array(z.object({ id: z.string().min(1), name: z.string() })).default([]),
  nextPageToken: z.string().optional(),
});
export const permissionListSchema = z.object({
  permissions: z
    .array(z.object({ type: z.string(), role: z.string(), emailAddress: z.string().optional() }))
    .default([]),
  nextPageToken: z.string().optional(),
});

export const spreadsheetSchema = z.object({
  sheets: z.array(z.object({ properties: z.object({ title: z.string() }) })).default([]),
});
export const valueRangesSchema = z.object({
  valueRanges: z.array(z.object({ values: z.array(z.array(z.unknown())).optional() })).default([]),
});

export const conferenceRecordListSchema = z.object({
  conferenceRecords: z
    .array(z.object({ name: z.string().regex(/^conferenceRecords\/[^/]+$/) }))
    .default([]),
  nextPageToken: z.string().optional(),
});
/** MeetTranscriptView's Google part: the document it was saved to. */
export const transcriptListSchema = z.object({
  transcripts: z
    .array(
      z
        .object({
          name: z.string(),
          state: z.string(),
          docsDestination: z.object({ document: z.string().min(1) }).optional(),
        })
        .transform(({ docsDestination, ...rest }) => ({
          ...rest,
          ...(docsDestination ? { document: docsDestination.document } : {}),
        })),
    )
    .default([]),
  nextPageToken: z.string().optional(),
});

export const customerSchema = z.object({ id: z.string().min(1).max(200) });
export const directoryUserSchema = z
  .object({
    primaryEmail: z.string().min(3),
    name: z.object({ fullName: z.string().optional() }).optional(),
    suspended: z.boolean().default(false),
  })
  .transform(({ primaryEmail, name, suspended }) => ({
    primaryEmail: primaryEmail.toLowerCase(),
    ...(name?.fullName ? { fullName: name.fullName } : {}),
    suspended,
  }));
export const userListSchema = z.object({
  users: z.array(directoryUserSchema).default([]),
  nextPageToken: z.string().optional(),
});
export const groupListSchema = z.object({
  groups: z.array(z.object({ email: z.string().min(3), name: z.string().optional() })).default([]),
  nextPageToken: z.string().optional(),
});
export const memberListSchema = z.object({
  members: z
    .array(
      z.object({ email: z.string().optional(), type: z.string(), status: z.string().optional() }),
    )
    .default([]),
  nextPageToken: z.string().optional(),
});

export const tokenAnswerSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive(),
});
