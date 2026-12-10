/**
 * U13 NFR12.26, BR5.3: `conversations*.json` is parsed with stream-json's token parser, packing
 * off, and U13 drives stream-json's Assembler itself, one top-level element at a time. The
 * characters held for the element are counted; past 20 MB it is dropped, the rest of it is
 * skipped token by token without holding anything, and it becomes a `too-large` item.
 */
import Assembler from 'stream-json/assembler.js';
import { jsonParser } from 'stream-json/core/parser.js';
import type { Token } from 'stream-json/core/parser.js';
import { none } from 'stream-chain';
import { ExportRefusedError } from '../../contract.ts';
import { REFUSED } from './zip.ts';

/** BR5.3: the largest conversation assembled, counted in characters of JSON text held. */
export const MAX_CONVERSATION_CHARS = 20 * 1024 * 1024;
/** Kept from a skipped conversation for its problem entry; longer values are not kept. */
const MAX_KEPT_FIELD = 500;

/** A skipped conversation keeps its `id`, `title` and `gizmo_id` (as `project`) when short. */
interface Kept {
  id?: string;
  title?: string;
  project?: string;
}
const KEPT: Record<string, keyof Kept> = { id: 'id', title: 'title', gizmo_id: 'project' };

export type ParsedItem = { kind: 'conversation'; value: unknown } | ({ kind: 'too-large' } & Kept);

/** A test hook: the most characters held at once for one element. */
export interface ParseStats {
  largestHeld: number;
}

type Packed = 'keyValue' | 'stringValue' | 'numberValue';
const PACKED: Partial<Record<Token['name'], Packed>> = {
  endKey: 'keyValue',
  endString: 'stringValue',
  endNumber: 'numberValue',
};

/** Yields every top-level element of the file's array, in order. */
export async function* readConversations(
  source: AsyncIterable<Uint8Array>,
  fileName: string,
  stats?: ParseStats,
): AsyncGenerator<ParsedItem> {
  const parse = jsonParser({
    packKeys: false,
    packStrings: false,
    packNumbers: false,
    streamValues: true,
  });
  const decoder = new TextDecoder('utf-8');
  const notList = () => new ExportRefusedError(`${fileName} is not a list of conversations`);

  let depth = 0;
  let started = false;
  let ended = false;
  // The element being read.
  let asm: Assembler | null = null;
  let skipping = false;
  let held = 0;
  let chunks: string[] = [];
  // Depth-2 key and its string, kept small, for a skipped element's problem entry.
  let inKey = false;
  let key: string | null = null;
  let keyText = '';
  let kept: Kept = {};
  let field = '';
  const out: ParsedItem[] = [];

  const startElement = () => {
    asm = new Assembler();
    skipping = false;
    held = 0;
    kept = {};
  };
  const endElement = () => {
    if (skipping) out.push({ kind: 'too-large', ...kept });
    else out.push({ kind: 'conversation', value: (asm as Assembler).current });
    asm = null;
    skipping = false;
  };
  const note = (n: number) => {
    held += n;
    if (stats) stats.largestHeld = Math.max(stats.largestHeld, held);
    if (!skipping && held > MAX_CONVERSATION_CHARS) {
      skipping = true;
      asm = null;
      chunks = [];
    }
  };

  const token = (t: Token) => {
    if (ended) throw new ExportRefusedError(REFUSED.damaged);
    if (!started) {
      if (t.name !== 'startArray') throw notList();
      started = true;
      depth = 1;
      return;
    }
    if (depth === 1) {
      if (t.name === 'endArray') {
        depth = 0;
        ended = true;
        return;
      }
      startElement();
    }
    // The element's own `id`, `title` and `gizmo_id`, when short strings (kept while skipping).
    if (depth === 2) {
      if (t.name === 'startKey') [inKey, keyText, key] = [true, '', null];
      else if (t.name === 'endKey') [inKey, key, field] = [false, keyText, ''];
      else if (t.name === 'stringChunk') {
        if (inKey) keyText = (keyText + t.value).slice(0, 64);
        else if (key !== null && field.length <= MAX_KEPT_FIELD) field += t.value;
      } else if (t.name === 'endString') {
        const as = key === null ? undefined : KEPT[key];
        if (as && field.length <= MAX_KEPT_FIELD) kept[as] = field;
        key = null;
      } else if (t.name !== 'startString') key = null;
    }

    if (t.name === 'startObject' || t.name === 'startArray') depth += 1;
    if (t.name === 'endObject' || t.name === 'endArray') depth -= 1;

    if (!skipping && asm) {
      const a: Assembler = asm;
      if (t.name === 'stringChunk' || t.name === 'numberChunk') {
        chunks.push(t.value);
        note(t.value.length);
      } else if (PACKED[t.name]) {
        const value = chunks.join('');
        chunks = [];
        a.consume({ name: PACKED[t.name] as Packed, value } as never);
      } else if (t.name !== 'startKey' && t.name !== 'startString' && t.name !== 'startNumber') {
        note(1);
        a.consume(t as never);
      }
    }
    const closesElement =
      depth === 1 &&
      (t.name === 'endObject' ||
        t.name === 'endArray' ||
        t.name === 'endString' ||
        t.name === 'endNumber' ||
        t.name === 'nullValue' ||
        t.name === 'trueValue' ||
        t.name === 'falseValue');
    if (closesElement) endElement();
  };

  const feed = (text: string | typeof none) => {
    let result;
    try {
      result = parse(text as string);
    } catch (error) {
      if (error instanceof ExportRefusedError) throw error;
      throw started ? new ExportRefusedError(REFUSED.damaged) : notList();
    }
    if (result && result !== none) for (const t of (result as { values: Token[] }).values) token(t);
  };

  for await (const chunk of source) {
    const text = decoder.decode(chunk, { stream: true });
    if (text) feed(text);
    yield* out.splice(0);
  }
  const rest = decoder.decode();
  if (rest) feed(rest);
  feed(none);
  yield* out.splice(0);
  if (!started) throw notList();
  if (!ended) throw new ExportRefusedError(REFUSED.damaged);
}
