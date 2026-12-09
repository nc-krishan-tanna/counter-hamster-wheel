/**
 * WebVTT transcripts to '<speaker>: <words>' lines (BR4.6, NFR12.14): U11's own small parser.
 * Cue timings, identifiers, NOTE, STYLE and REGION blocks are dropped; one speaker's consecutive
 * cues become one line.
 */

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  lrm: '',
  rlm: '',
};

function decode(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole;
    const code =
      name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

export function vttToText(vtt: string): string {
  const turns: { speaker: string | null; words: string }[] = [];
  for (const block of vtt.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n');
    const timing = lines.findIndex((l) => l.includes('-->'));
    // The header, NOTE, STYLE and REGION blocks carry no timing line.
    if (timing < 0) continue;
    const payload = lines.slice(timing + 1).join(' ');
    const speaker = /<v(?:\.[^\s>]*)?\s+([^>]+)>/.exec(payload)?.[1]?.trim() ?? null;
    const words = decode(payload.replace(/<[^>]*>/g, ''))
      .replace(/\s+/g, ' ')
      .trim();
    if (!words) continue;
    const last = turns.at(-1);
    if (last && last.speaker === speaker) last.words += ` ${words}`;
    else turns.push({ speaker, words });
  }
  return turns.map((t) => (t.speaker ? `${t.speaker}: ${t.words}` : t.words)).join('\n');
}
