/**
 * Microsoft answers (NFR12.12, NFR5.25): zod schemas holding only the fields U11 reads. Unknown
 * fields are dropped; a missing required field makes the answer `unavailable` (client.ts).
 */
import { z } from 'zod';

const text = z.string().max(100_000);
const id = z.string().min(1).max(1_000);
const link = {
  '@odata.nextLink': z.string().max(4_000).optional(),
  '@odata.deltaLink': z.string().max(4_000).optional(),
};
const page = <T extends z.ZodType>(item: T) => z.object({ value: z.array(item), ...link });

/** The `roles` and `tid` of an app-only token's payload (Q1 A); nothing else is trusted. */
export const tokenClaimsSchema = z.object({
  tid: z.string().min(1).max(100),
  roles: z.array(z.string().max(200)).max(1_000),
});

export const userSchema = z.object({
  id,
  displayName: text.nullish(),
  mail: text.nullish(),
  accountEnabled: z.boolean().nullish(),
});
export const userPageSchema = page(userSchema);

export const groupSchema = z.object({ id, displayName: text.nullish() });
export const groupPageSchema = page(groupSchema);
export const memberPageSchema = page(
  z.object({
    '@odata.type': z.string().max(200).optional(),
    id,
    accountEnabled: z.boolean().nullish(),
  }),
);

export const siteSchema = z.object({ id, displayName: text.nullish(), name: text.nullish() });
export const sitePageSchema = page(siteSchema);

export const driveSchema = z.object({ id, name: text.nullish(), driveType: text.nullish() });
export const drivePageSchema = page(driveSchema);

/** DriveItemView (entities.md). */
export const driveItemSchema = z.object({
  id,
  name: text.nullish(),
  root: z.object({}).optional(),
  file: z.object({ mimeType: text.optional() }).optional(),
  folder: z.object({}).optional(),
  package: z.object({}).optional(),
  deleted: z.object({}).optional(),
  parentReference: z.object({ driveId: text.optional(), id: text.optional() }).optional(),
  size: z.number().int().min(0).nullish(),
  webUrl: text.nullish(),
  lastModifiedDateTime: text.nullish(),
  lastModifiedBy: z.object({ user: z.object({ displayName: text.nullish() }).nullish() }).nullish(),
  '@microsoft.graph.downloadUrl': z.string().max(8_000).optional(),
});
export type DriveItem = z.infer<typeof driveItemSchema>;
export const deltaPageSchema = page(driveItemSchema);
export const childrenPageSchema = page(driveItemSchema);

export const teamSchema = z.object({ id, displayName: text.nullish() });
export const teamPageSchema = page(teamSchema);
export const channelSchema = z.object({ id, displayName: text.nullish() });
export const channelPageSchema = page(channelSchema);

/** One Teams message (ChannelThreadView and ChatDayView messages). */
export const channelMessageSchema = z.object({
  id,
  replyToId: text.nullish(),
  messageType: text.nullish(),
  createdDateTime: z.string().max(40),
  lastModifiedDateTime: z.string().max(40).nullish(),
  deletedDateTime: z.string().max(40).nullish(),
  subject: text.nullish(),
  body: z.object({ contentType: text.nullish(), content: z.string().nullish() }),
  from: z
    .object({
      user: z.object({ displayName: text.nullish() }).nullish(),
      application: z.object({ displayName: text.nullish() }).nullish(),
    })
    .nullish(),
  attachments: z.array(z.object({ contentType: text.nullish(), name: text.nullish() })).nullish(),
  webUrl: text.nullish(),
});
export type GraphMessage = z.infer<typeof channelMessageSchema>;
export const rootMessageSchema = channelMessageSchema.extend({
  replies: z.array(channelMessageSchema).optional(),
});
export const rootPageSchema = page(rootMessageSchema);
export const messagePageSchema = page(channelMessageSchema);

export const chatSchema = z.object({
  id,
  chatType: text,
  topic: text.nullish(),
  webUrl: text.nullish(),
  members: z.array(z.object({ displayName: text.nullish() })).nullish(),
});
export const chatPageSchema = page(chatSchema);

/** TranscriptView (entities.md). */
export const transcriptSchema = z.object({
  id,
  meetingId: id,
  createdDateTime: z.string().max(40),
});
export const transcriptPageSchema = page(transcriptSchema);
export const transcriptInfoSchema = z.object({ id, createdDateTime: z.string().max(40) });
export const meetingSchema = z.object({
  id,
  subject: text.nullish(),
  joinWebUrl: z.string().max(8_000).nullish(),
  startDateTime: z.string().max(40).nullish(),
});

export const subscriptionSchema = z.object({ id, expirationDateTime: z.string().max(40) });

/** A Graph change notification body (BR5.4): only each item's clientState is read. */
export const notificationSchema = z.object({
  value: z.array(z.object({ clientState: z.string().max(1_000).optional() })).min(1),
});
