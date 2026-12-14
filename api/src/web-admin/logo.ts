/**
 * Reading an uploaded logo (U19 CC7, NFR5.5): the type comes from the file's first bytes (PNG and
 * WebP signatures, or an XML document whose root is `<svg>`), never from its name or the type the
 * browser sent. At most 512 KB. An SVG is cleaned (`svg.ts`) and its cleaned bytes are what is kept.
 */
import { cleanSvg } from './svg.ts';

export const MAX_LOGO_BYTES = 512 * 1024;

export type LogoType = 'image/png' | 'image/webp' | 'image/svg+xml';
export type ReadLogo =
  | { ok: true; contentType: LogoType; bytes: Buffer }
  | { ok: false; code: 'validation-failed' | 'payload-too-large'; message: string };

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const wrongType = {
  ok: false,
  code: 'validation-failed',
  message: 'Use a PNG, SVG or WebP file.',
} as const;

/** An XML text whose first element is `<svg`, after any declaration, comments and DOCTYPE. */
function looksLikeSvg(bytes: Buffer) {
  const head = bytes.subarray(0, 4096).toString('utf8').replace(/^﻿/, '');
  const start = head
    .replace(/^\s*(<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>|\s+)*/i, '')
    .slice(0, 5);
  return /^<svg[\s>/]/.test(start);
}

export function readLogo(bytes: Buffer): ReadLogo {
  if (bytes.length > MAX_LOGO_BYTES)
    return { ok: false, code: 'payload-too-large', message: 'The logo is larger than 512 KB.' };
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE))
    return { ok: true, contentType: 'image/png', bytes };
  if (
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  )
    return { ok: true, contentType: 'image/webp', bytes };
  if (!looksLikeSvg(bytes)) return wrongType;
  const cleaned = cleanSvg(bytes.toString('utf8'));
  if (!cleaned.ok)
    return {
      ok: false,
      code: 'validation-failed',
      message: 'This SVG contains parts we cannot accept.',
    };
  return { ok: true, contentType: 'image/svg+xml', bytes: Buffer.from(cleaned.svg, 'utf8') };
}
