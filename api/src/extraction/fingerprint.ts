/**
 * U9 BR4.2: a statement's fingerprint. The same statement in another form (case, width, ligatures,
 * punctuation, spacing) gets the same fingerprint, so it is recognised without a model call.
 */
import { createHash } from 'node:crypto';

/** NFKC, lower case, each run of punctuation, symbols and white space as one space, trimmed. */
export const normalise = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, ' ')
    .trim();

/** SHA-256 (hex) of the normalised statement text. */
export const fingerprint = (text: string) =>
  createHash('sha256').update(normalise(text)).digest('hex');
