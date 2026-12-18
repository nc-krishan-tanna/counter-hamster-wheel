/** Slack posting. Only `reply/index.ts` imports this (the ESLint boundary rule). */
import type { Card } from '../content.ts';
import type { Outbound } from '../http.ts';

export type SlackTarget =
  | { kind: 'slack-dm'; channelId: string }
  | { kind: 'slack-ephemeral'; channelId: string; userId: string; threadTs?: string }
  | { kind: 'slack-response'; responseUrl: string };

/** Slack answers that mean the bot token itself is no good (BR5.6). */
const KEY_ERRORS = new Set([
  'invalid_auth',
  'token_revoked',
  'account_inactive',
  'not_authed',
  'token_expired',
]);

export type PostResult = { ok: true } | { ok: false; keyProblem: boolean };

export function slackBlocks(card: Card) {
  const section = (text: string) => ({ type: 'section', text: { type: 'mrkdwn', text } });
  return [
    ...(card.title ? [section(`*${card.title}*`)] : []),
    ...card.lines.map(section),
    ...(card.link ? [section(`<${card.link.url}|${card.link.label}>`)] : []),
    ...(card.buttons
      ? [
          {
            type: 'actions',
            elements: card.buttons.map((b, i) => ({
              type: 'button',
              action_id: `gap_${i}`,
              text: { type: 'plain_text', text: b.label },
              value: b.value,
            })),
          },
        ]
      : []),
  ];
}

export async function postSlack(
  d: { outbound: Outbound; apiUrl: string; botToken: string },
  target: SlackTarget,
  card: Card,
): Promise<PostResult> {
  const message = {
    blocks: slackBlocks(card),
    text: [card.title, ...card.lines].filter(Boolean).join('\n'),
  };
  const json = { 'content-type': 'application/json; charset=utf-8' };
  try {
    if (target.kind === 'slack-response') {
      const res = await d.outbound.fetch(
        target.responseUrl,
        {
          method: 'POST',
          headers: json,
          body: JSON.stringify({ response_type: 'ephemeral', ...message }),
        },
        'slack-response-url',
      );
      return res.ok ? { ok: true } : { ok: false, keyProblem: false };
    }
    const ephemeral = target.kind === 'slack-ephemeral';
    const body = ephemeral
      ? {
          channel: target.channelId,
          user: target.userId,
          ...(target.threadTs ? { thread_ts: target.threadTs } : {}),
          ...message,
        }
      : { channel: target.channelId, ...message };
    const res = await d.outbound.fetch(
      `${d.apiUrl}/${ephemeral ? 'chat.postEphemeral' : 'chat.postMessage'}`,
      {
        method: 'POST',
        headers: { ...json, authorization: `Bearer ${d.botToken}` },
        body: JSON.stringify(body),
      },
    );
    const answer = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (res.ok && answer.ok) return { ok: true };
    return { ok: false, keyProblem: KEY_ERRORS.has(answer.error ?? '') };
  } catch {
    return { ok: false, keyProblem: false };
  }
}

/** The person's work email from their Slack profile, or null. */
export async function slackEmail(
  d: { outbound: Outbound; apiUrl: string; botToken: string },
  userId: string,
): Promise<string | null> {
  try {
    const res = await d.outbound.fetch(
      `${d.apiUrl}/users.info?user=${encodeURIComponent(userId)}`,
      {
        headers: { authorization: `Bearer ${d.botToken}` },
      },
    );
    const body = (await res.json()) as { user?: { profile?: { email?: string } } };
    return body.user?.profile?.email ?? null;
  } catch {
    return null;
  }
}
