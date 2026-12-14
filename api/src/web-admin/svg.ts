/**
 * SVG logo cleaning (U19 NFR5.5; security design, Logo upload and serving; infrastructure
 * specification, API tables). DOMPurify in its SVG profile, on the server over jsdom, parsing the
 * file as XML. Comments, the XML declaration, DOCTYPE, `<metadata>`, `<style>` and editor namespaces
 * are removed and tolerated. The file is refused when anything that could run script or load
 * something was removed: a script-capable element, an `on*` attribute, or a reference outside the
 * file (`href` or `xlink:href` not starting with `#`, `url(...)` not starting with `#`). Entity
 * declarations are refused before parsing. What is stored is the cleaned serialisation.
 */
import { createRequire } from 'node:module';
import createDOMPurify from 'dompurify';

/** The small part of jsdom used here: jsdom ships no types, and the API compiles without the DOM. */
interface SvgElement {
  nodeType: number;
  localName: string;
  namespaceURI: string | null;
  children: { length: number };
  firstElementChild: SvgElement | null;
}
interface SvgWindow {
  DOMParser: new () => {
    parseFromString(
      text: string,
      type: 'image/svg+xml',
    ): {
      documentElement: SvgElement | null;
      getElementsByTagName(name: string): { length: number };
    };
  };
  XMLSerializer: new () => { serializeToString(node: SvgElement): string };
}
const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new (html: string) => { window: SvgWindow };
};

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Elements whose removal means the file tried to run or load something. */
const DANGEROUS_ELEMENTS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'handler',
  'listener',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
  'discard',
]);

const window = new JSDOM('').window;
const purify = createDOMPurify(window as unknown as Parameters<typeof createDOMPurify>[0]);

/** A reference outside the file: an href or a CSS `url()` whose target does not start with `#`. */
const external = (name: string, value: string) =>
  ((name === 'href' || name === 'xlink:href') && !value.trim().startsWith('#')) ||
  /url\(\s*['"]?\s*(?!#)/i.test(value);

purify.addHook('uponSanitizeAttribute', (_node, data) => {
  if (external(data.attrName, data.attrValue)) data.keepAttr = false;
});

export type CleanedSvg = { ok: true; svg: string } | { ok: false };

/** True when `text` is a well-formed XML document whose root is an SVG `<svg>` element. */
function isSvgDocument(text: string) {
  const doc = new window.DOMParser().parseFromString(text, 'image/svg+xml');
  const root = doc.documentElement;
  return (
    root?.localName === 'svg' &&
    root.namespaceURI === SVG_NS &&
    doc.getElementsByTagName('parsererror').length === 0
  );
}

/** One entry of DOMPurify's `removed` list (an element, or an attribute of one). */
interface Removed {
  element?: { nodeType: number; localName?: string };
  attribute?: { name: string; value: string } | null;
}

function refusedRemoval(entry: Removed) {
  if (entry.attribute) {
    const { name, value } = entry.attribute;
    return name.toLowerCase().startsWith('on') || external(name, value);
  }
  const element = entry.element;
  return element?.nodeType === 1 && DANGEROUS_ELEMENTS.has((element.localName ?? '').toLowerCase());
}

export function cleanSvg(text: string): CleanedSvg {
  // Entity declarations (expansion attacks) are refused, never expanded.
  if (/<!ENTITY/i.test(text)) return { ok: false };
  const bare = text
    .replace(/^﻿/, '')
    .replace(/<\?xml[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
  if (!isSvgDocument(bare)) return { ok: false };
  // HTML parsing gives DOMPurify the names it knows (`clipPath` as `clippath`); the cleaned tree is
  // then written back as XML, which puts back the namespace declarations a file needs.
  const fragment = purify.sanitize(bare, {
    USE_PROFILES: { svg: true, svgFilters: true },
    // `<use>` is safe once the hook has dropped every reference outside the file.
    ADD_TAGS: ['use'],
    FORBID_TAGS: ['style', 'metadata', 'foreignObject'],
    KEEP_CONTENT: false,
    RETURN_DOM_FRAGMENT: true,
  });
  if ((purify.removed as Removed[]).some(refusedRemoval)) return { ok: false };
  const root = (fragment as unknown as SvgElement).firstElementChild;
  if (
    !root ||
    root.localName !== 'svg' ||
    (fragment as unknown as SvgElement).children.length !== 1
  )
    return { ok: false };
  const out = new window.XMLSerializer().serializeToString(root);
  return isSvgDocument(out) ? { ok: true, svg: out } : { ok: false };
}
