/**
 * Slack's message markup to plain text (BR4.2) by fixed patterns only: mentions become names,
 * links keep their label and address, the three escapes are decoded last, emphasis is kept as
 * written. The output is untrusted text for U9.
 */
const SPECIAL: Record<string, string> = {
  here: '@here',
  channel: '@channel',
  everyone: '@everyone',
};

/** Converts one `<...>` token. */
function token(inner: string, nameOf: (userId: string) => string): string {
  const bar = inner.indexOf('|');
  const target = bar === -1 ? inner : inner.slice(0, bar);
  const label = bar === -1 ? '' : inner.slice(bar + 1);
  if (target.startsWith('@')) return `@${nameOf(target.slice(1))}`;
  if (target.startsWith('#')) return `#${label || target.slice(1)}`;
  if (target.startsWith('!')) {
    const special = SPECIAL[target.slice(1)];
    if (special) return special;
    return label || `@${target.slice(1).split('^')[0]}`;
  }
  return label ? `${label} (${target})` : target;
}

export function toPlainText(text: string, nameOf: (userId: string) => string): string {
  return text
    .replace(/<([^<>]+)>/g, (_, inner: string) => token(inner, nameOf))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** The people a text mentions, once each, so each is looked up once (NFR12.20). */
export const mentionedUsers = (text: string) => [
  ...new Set(
    [...text.matchAll(/<@([A-Z0-9]{2,30})(?:\|[^<>]*)?>/g)].flatMap((m) => (m[1] ? [m[1]] : [])),
  ),
];
