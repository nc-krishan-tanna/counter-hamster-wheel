/**
 * Slack's answers as U12 reads them (NFR5.29), and the id patterns (NFR5.31, R-03). Each schema
 * keeps only the fields U12 uses; anything else Slack sends is dropped on parse.
 */
import { z } from 'zod';

/** Public (`C`) and private (`G`, older) channel ids; never `D`, a direct message (R-03). */
export const CHANNEL_ID = /^[CG][A-Z0-9]{2,30}$/;
/** Slack's message timestamp: Unix seconds, a dot, six digits. */
export const TS = /^\d{10}\.\d{6}$/;

export const isChannelId = (id: unknown): id is string =>
  typeof id === 'string' && CHANNEL_ID.test(id);
export const isTs = (ts: unknown): ts is string => typeof ts === 'string' && TS.test(ts);

export const threadId = (channel: string, ts: string) => `thread:${channel}:${ts}`;
export const channelScopeId = (channel: string) => `channel:${channel}`;

/** `thread:<channel>:<ts>`, or null for anything else (BR3.7, BR4.4). */
export function parseThreadId(externalId: string): { channel: string; ts: string } | null {
  const parts = externalId.split(':');
  if (parts.length !== 3 || parts[0] !== 'thread') return null;
  const [, channel, ts] = parts;
  return isChannelId(channel) && isTs(ts) ? { channel, ts } : null;
}

const nextCursor = z.object({ next_cursor: z.string().optional() }).optional();

export const authTestSchema = z.object({
  team_id: z.string().min(1).max(40),
  is_enterprise_install: z.boolean().optional(),
});

export const listPageSchema = z.object({
  channels: z.array(
    z.object({
      id: z.string().min(1).max(40),
      name: z.string().max(1_000),
      is_private: z.boolean().optional(),
      is_ext_shared: z.boolean().optional(),
      is_archived: z.boolean().optional(),
    }),
  ),
  response_metadata: nextCursor,
});

export const messageSchema = z.object({
  ts: z.string().max(40),
  user: z.string().max(40).optional(),
  username: z.string().max(200).optional(),
  bot_profile: z.object({ name: z.string().max(200).optional() }).optional(),
  text: z.string().optional(),
  subtype: z.string().max(60).optional(),
  thread_ts: z.string().max(40).optional(),
  reply_count: z.number().int().min(0).optional(),
  latest_reply: z.string().max(40).optional(),
  edited: z.object({ ts: z.string().max(40) }).optional(),
  files: z.array(z.object({ name: z.string().optional() })).optional(),
});
export type SlackMessage = z.infer<typeof messageSchema>;

/**
 * BR3.3: only people's and apps' messages count. `tombstone` is a deleted first message whose
 * replies remain (BR3.2 counts it by its latest reply); every other subtype is a system notice.
 */
const COUNTED = new Set([
  'bot_message',
  'thread_broadcast',
  'file_share',
  'me_message',
  'tombstone',
]);
export const counts = (m: { subtype?: string | undefined }) =>
  m.subtype === undefined || COUNTED.has(m.subtype);

/** BR3.7: a reply (also one sent to the channel) maps to its thread; null for a malformed ts. */
export function threadOf(
  channel: string,
  m: { ts?: string | undefined; thread_ts?: string | undefined },
) {
  const ts = m.thread_ts && m.thread_ts !== m.ts ? m.thread_ts : m.ts;
  return isChannelId(channel) && isTs(ts) ? threadId(channel, ts) : null;
}

export const historyPageSchema = z.object({
  messages: z.array(messageSchema),
  has_more: z.boolean().optional(),
  response_metadata: nextCursor,
});
export const repliesPageSchema = historyPageSchema;

export const userInfoSchema = z.object({
  user: z.object({
    id: z.string().max(40),
    name: z.string().max(200),
    real_name: z.string().max(200).optional(),
    profile: z
      .object({
        display_name: z.string().max(200).optional(),
        real_name: z.string().max(200).optional(),
      })
      .optional(),
  }),
});

export const permalinkSchema = z.object({ permalink: z.string().max(2000) });

export const joinSchema = z.object({});
