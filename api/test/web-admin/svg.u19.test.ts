import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cleanSvg } from '../../src/web-admin/svg.ts';

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/svg/${name}.svg`, import.meta.url), 'utf8');

/** U19 NFR5.5, security design (Logo upload and serving): SVG cleaning. */
describe('cleanSvg', () => {
  it.each(['script', 'onload', 'external-href', 'foreign-object', 'remote-use', 'entities'])(
    'refuses the hostile %s file',
    (name) => {
      expect(cleanSvg(fixture(name))).toEqual({ ok: false });
    },
  );

  it.each(['inkscape', 'illustrator', 'figma'])(
    'accepts a real %s export and drops its comments, declarations, metadata and editor parts',
    (name) => {
      const result = cleanSvg(fixture(name));
      if (!result.ok) throw new Error(`${name} was refused`);
      expect(result.svg).toMatch(/^<svg[\s>]/);
      expect(result.svg).toContain('xmlns="http://www.w3.org/2000/svg"');
      for (const gone of ['<?xml', '<!--', '<!DOCTYPE', '<metadata', 'sodipodi', 'inkscape:'])
        expect(result.svg).not.toContain(gone);
    },
  );

  it('keeps the drawing and internal references', () => {
    const result = cleanSvg(fixture('figma'));
    if (!result.ok) throw new Error('refused');
    expect(result.svg).toContain('<linearGradient');
    expect(result.svg).toMatch(/xlink:href="#mark"|href="#mark"/);
    expect(result.svg).toContain('fill="url(#paint0_linear_1_2)"');
  });

  it('stores the cleaned serialisation, which itself cleans to the same bytes', () => {
    const first = cleanSvg(fixture('inkscape'));
    if (!first.ok) throw new Error('refused');
    expect(cleanSvg(first.svg)).toEqual(first);
  });

  it('refuses text that is not an SVG document', () => {
    expect(cleanSvg('<html><body>hi</body></html>')).toEqual({ ok: false });
    expect(cleanSvg('not xml at all')).toEqual({ ok: false });
    expect(cleanSvg('<svg xmlns="http://www.w3.org/2000/svg"><rect></svg>')).toEqual({
      ok: false,
    });
  });
});
