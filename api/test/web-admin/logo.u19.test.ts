import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_LOGO_BYTES, readLogo } from '../../src/web-admin/logo.ts';

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('0000000dIHDR', 'latin1'),
]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF', 'latin1'),
  Buffer.from([0x24, 0, 0, 0]),
  Buffer.from('WEBPVP8 ', 'latin1'),
]);
const SVG = readFileSync(new URL('./fixtures/svg/figma.svg', import.meta.url));

/** U19 NFR5.5, CC7: the logo's type comes from its bytes; at most 512 KB. */
describe('readLogo', () => {
  it('reads PNG and WebP from their signatures and keeps the bytes', () => {
    expect(readLogo(PNG)).toEqual({ ok: true, contentType: 'image/png', bytes: PNG });
    expect(readLogo(WEBP)).toEqual({ ok: true, contentType: 'image/webp', bytes: WEBP });
  });

  it('reads an SVG from its root element and stores the cleaned serialisation', () => {
    const result = readLogo(SVG);
    expect(result).toMatchObject({ ok: true, contentType: 'image/svg+xml' });
    if (!result.ok) return;
    expect(result.bytes.toString('utf8')).toMatch(/^<svg/);
    expect(result.bytes.equals(SVG)).toBe(false);
  });

  it('refuses another type, whatever it is called', () => {
    const gif = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1');
    expect(readLogo(gif)).toEqual({
      ok: false,
      code: 'validation-failed',
      message: 'Use a PNG, SVG or WebP file.',
    });
    expect(readLogo(Buffer.from('%PDF-1.7', 'latin1'))).toMatchObject({ ok: false });
    expect(readLogo(Buffer.alloc(0))).toMatchObject({ ok: false, code: 'validation-failed' });
  });

  it('refuses a file over 512 KB', () => {
    const big = Buffer.concat([PNG, Buffer.alloc(MAX_LOGO_BYTES)]);
    expect(readLogo(big)).toEqual({
      ok: false,
      code: 'payload-too-large',
      message: 'The logo is larger than 512 KB.',
    });
  });

  it('refuses an SVG it cannot clean', () => {
    const hostile = readFileSync(new URL('./fixtures/svg/script.svg', import.meta.url));
    expect(readLogo(hostile)).toEqual({
      ok: false,
      code: 'validation-failed',
      message: 'This SVG contains parts we cannot accept.',
    });
  });
});
