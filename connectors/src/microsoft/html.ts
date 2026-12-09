/**
 * Teams message bodies to plain text (BR4.7, NFR12.14) with html-to-text: line breaks and list
 * items kept, link targets dropped, mentions kept as the name, images as '[image]', and one line
 * per attachment ('[attachment: <name>]' or '[card]'). System messages give null.
 */
import { convert, type FormatCallback } from 'html-to-text';
import type { GraphMessage } from './schemas.ts';

const imageMarker: FormatCallback = (_elem, _walk, builder) => builder.addInline('[image]');

const OPTIONS = {
  wordwrap: false as const,
  formatters: { imageMarker },
  selectors: [
    { selector: 'a', options: { ignoreHref: true } },
    { selector: 'img', format: 'imageMarker' },
    // Teams marks where an attachment sits; the attachment list below names it.
    { selector: 'attachment', format: 'skip' },
    ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((selector) => ({
      selector,
      options: { uppercase: false },
    })),
  ],
};

function attachmentLine(a: { contentType?: string | null; name?: string | null }) {
  const type = a.contentType ?? '';
  // A quoted reply repeats a message already in the conversation.
  if (type === 'messageReference') return null;
  if (type.includes('card')) return '[card]';
  return `[attachment: ${a.name ?? 'file'}]`;
}

export function messageText(m: GraphMessage): string | null {
  if ((m.messageType ?? 'message') !== 'message') return null;
  const content = m.body.content ?? '';
  const body = (m.body.contentType ?? 'text') === 'html' ? convert(content, OPTIONS) : content;
  const lines = [body.trim(), ...(m.attachments ?? []).map(attachmentLine)];
  return lines.filter((l): l is string => Boolean(l)).join('\n');
}
