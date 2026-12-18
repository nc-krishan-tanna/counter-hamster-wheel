/**
 * The words of every message, platform-neutral (AC4.3.2): one `Card` that the Slack and Teams
 * renderers draw, so both platforms always carry the same answer.
 */
import type { Answer, SearchResult } from './api-client.ts';

export interface Card {
  title?: string;
  lines: string[];
  link?: { label: string; url: string };
  buttons?: { label: string; value: string }[];
}

export const DAY_MS = 86_400_000;

export const ERROR_CARD: Card = {
  lines: ["I can't answer right now. Please try again in a few minutes."],
};
export const UNMATCHED_CARD: Card = {
  lines: ["I can't match your account. Ask an Admin to invite your work email."],
};
export const SUSPENDED_CARD: Card = {
  lines: ["Your organisation's access to Context Engine is suspended."],
};
export const EMPTY_CARD: Card = { lines: ['Ask me a question about how we work.'] };
export const TOO_LONG_CARD: Card = {
  lines: ["That's too long for me; please ask in under 1,500 characters."],
};
export const BUSY_CARD: Card = { lines: ["I'm busy right now. Please try again in a minute."] };
export const CHANNEL_NOTE = "I've sent you the answer in a direct message.";

const days = (iso: string | null, now: number) => {
  if (!iso) return null;
  return Math.max(0, Math.floor((now - Date.parse(iso)) / DAY_MS));
};
const ago = (n: number) => (n === 0 ? 'today' : n === 1 ? '1 day ago' : `${n} days ago`);

/** About 300 characters, cut at a word. */
export function excerpt(text: string, max = 300) {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return `"${flat}"`;
  const cut = flat.slice(0, max);
  return `"${cut.slice(0, Math.max(cut.lastIndexOf(' '), 1)).trim()}…"`;
}

export function closestCard(r: SearchResult, content: string | null, now = Date.now()): Card {
  const names = r.owners.map((o) => o.name).filter((n): n is string => !!n);
  const d = days(r.lastReviewedAt, now);
  const lines = [
    ...(content ? [excerpt(content)] : [r.title]),
    `Owner: ${names.length ? names.join(', ') : 'not set'} - ${d === null ? 'not yet reviewed' : `reviewed ${ago(d)}`}`,
  ];
  if (r.freshness === 'stale' && d !== null)
    lines.push(`Note: last reviewed ${d} days ago; it may be out of date.`);
  return {
    title: 'Closest approved item',
    lines,
    link: { label: 'Open in Context Engine', url: r.url },
  };
}

export const gapButtons = (question: string, userId: string) => [
  { label: 'Raise a gap', value: JSON.stringify({ q: question, u: userId }) },
  { label: 'No thanks', value: JSON.stringify({ q: '', u: userId }) },
];

export const noMatchCard = (question: string, userId: string): Card => ({
  lines: ['Nothing approved matches.', 'Want to ask the owners to fill the gap?'],
  buttons: gapButtons(question, userId),
});

export const noAnswerCard = (question: string, userId: string): Card => ({
  lines: ['None of these answers it.', 'Want to ask the owners to fill the gap?'],
  buttons: gapButtons(question, userId),
});

export function answerCard(a: Answer): Card {
  const sources = a.citations
    .map((c) => {
      const owner = c.owners?.map((o) => o.name).filter(Boolean)[0];
      return `${c.title ?? c.itemId}${owner ? ` (${owner})` : ''}`;
    })
    .join('; ');
  const first = a.citations.find((c) => c.url);
  return {
    title: 'AI-written answer',
    lines: [a.answer ?? '', ...(sources ? [`Sources: ${sources}`] : [])],
    ...(first?.url ? { link: { label: 'Open', url: first.url } } : {}),
  };
}

export const gapRaisedCard: Card = { lines: ["Thanks. I've asked the owners to look at this."] };
export const gapDeclinedCard: Card = { lines: ['No problem.'] };
