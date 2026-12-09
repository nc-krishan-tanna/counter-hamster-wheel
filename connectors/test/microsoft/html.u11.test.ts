import { describe, expect, it } from 'vitest';
import { messageText } from '../../src/microsoft/html.ts';
import type { GraphMessage } from '../../src/microsoft/schemas.ts';

const message = (o: Partial<GraphMessage>): GraphMessage => ({
  id: 'm',
  createdDateTime: '2026-12-08T09:00:00Z',
  body: { contentType: 'html', content: '' },
  ...o,
});

/** BR4.7, NFR12.14: message bodies to plain text with html-to-text. */
describe('message bodies', () => {
  it('keeps line breaks and list items, and drops link targets', () => {
    const text = messageText(
      message({
        body: {
          contentType: 'html',
          content:
            '<p>First line<br>second line</p><ul><li>one</li><li>two</li></ul><h1>Heading</h1><p><a href="https://x.example/secret">a link</a></p>',
        },
      }),
    );
    expect(text).toContain('First line\nsecond line');
    expect(text).toMatch(/\* one\n \* two/);
    expect(text).toContain('Heading');
    expect(text).not.toContain('HEADING');
    expect(text).toContain('a link');
    expect(text).not.toContain('x.example');
  });

  it("a mention becomes the person's name; attachments, cards and images become markers", () => {
    const text = messageText(
      message({
        body: {
          contentType: 'html',
          content:
            '<div>Hi <at id="0">Alice Generated</at>, see <img src="https://x.example/i.png" alt="pic"></div><attachment id="a1"></attachment>',
        },
        attachments: [
          { contentType: 'reference', name: 'plan.docx' },
          { contentType: 'application/vnd.microsoft.card.adaptive', name: null },
          { contentType: 'messageReference', name: null },
        ],
      }),
    );
    expect(text).toBe('Hi Alice Generated, see [image]\n[attachment: plan.docx]\n[card]');
  });

  it('plain text bodies are kept; system messages are left out', () => {
    expect(messageText(message({ body: { contentType: 'text', content: 'just text' } }))).toBe(
      'just text',
    );
    expect(
      messageText(
        message({
          messageType: 'systemEventMessage',
          body: { contentType: 'html', content: '<p>x</p>' },
        }),
      ),
    ).toBeNull();
  });
});
