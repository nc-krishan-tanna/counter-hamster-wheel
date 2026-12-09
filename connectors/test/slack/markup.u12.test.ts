import { describe, expect, it } from 'vitest';
import { mentionedUsers, toPlainText } from '../../src/slack/markup.ts';

const names = new Map([
  ['U0ALICE01', 'alice.g'],
  ['U0BOB0001', 'Bob Generated'],
]);
const plain = (text: string) => toPlainText(text, (id) => names.get(id) ?? id);

/** Slack markup to plain text (BR4.2). */
describe('markup', () => {
  it('turns people and channel mentions into names', () => {
    expect(plain('Hi <@U0ALICE01> and <@U0BOB0001|bob>')).toBe('Hi @alice.g and @Bob Generated');
    expect(plain('see <#C0RANDOM01|random> and <#C0OTHER01>')).toBe('see #random and #C0OTHER01');
    expect(plain('<@U0NOBODY1> left')).toBe('@U0NOBODY1 left');
  });

  it('turns special mentions into @here, @channel and @everyone', () => {
    expect(plain('<!here> <!channel> <!everyone|everyone> <!subteam^S01|@eng>')).toBe(
      '@here @channel @everyone @eng',
    );
    expect(plain('due <!date^1765274400^{date}|9 Dec 2026>')).toBe('due 9 Dec 2026');
  });

  it('keeps links readable: label (url), or the url alone', () => {
    expect(plain('read <https://example.org/doc|the doc> or <https://example.org/x>')).toBe(
      'read the doc (https://example.org/doc) or https://example.org/x',
    );
    expect(plain('<mailto:a@example.org|a@example.org>')).toBe(
      'a@example.org (mailto:a@example.org)',
    );
  });

  it('decodes the three escapes once, after the markup, and keeps emphasis as written', () => {
    expect(plain('a &lt;b&gt; &amp;lt; *bold* _it_ ~st~ `code`')).toBe(
      'a <b> &lt; *bold* _it_ ~st~ `code`',
    );
    expect(plain('&lt;@U0ALICE01&gt;')).toBe('<@U0ALICE01>');
  });

  it('lists each person mentioned once', () => {
    expect(mentionedUsers('<@U0ALICE01> <@U0BOB0001|b> <@U0ALICE01> <#C1|x>')).toEqual([
      'U0ALICE01',
      'U0BOB0001',
    ]);
  });
});
