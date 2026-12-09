import { describe, expect, it } from 'vitest';
import { vttToText } from '../../src/microsoft/vtt.ts';

/** BR4.6: WebVTT transcripts to '<speaker>: <words>' lines (NFR12.14: U11's own small parser). */
describe('WebVTT', () => {
  it("gives one line per speaker turn, joining one speaker's consecutive cues", () => {
    const vtt = [
      'WEBVTT',
      '',
      '1',
      '00:00:00.000 --> 00:00:02.000',
      '<v Alice>Hello.</v>',
      '',
      '2',
      '00:00:02.000 --> 00:00:03.000',
      '<v Alice>Shall we?</v>',
      '',
      '00:00:03.000 --> 00:00:04.000',
      '<v Bob>Yes.</v>',
      '',
      '00:00:04.000 --> 00:00:05.000',
      '<v Alice>Good.</v>',
    ].join('\n');
    expect(vttToText(vtt)).toBe('Alice: Hello. Shall we?\nBob: Yes.\nAlice: Good.');
  });

  it('ignores NOTE and STYLE blocks, strips other tags and decodes entities', () => {
    const vtt = [
      'WEBVTT',
      '',
      'NOTE generated',
      '',
      'STYLE',
      '::cue { color: red }',
      '',
      '00:00:00.000 --> 00:00:02.000 align:start',
      '<v.loud Carol Smith><b>Tom &amp; Jerry</b> &lt;3</v>',
    ].join('\r\n');
    expect(vttToText(vtt)).toBe('Carol Smith: Tom & Jerry <3');
  });

  it('a cue without a voice tag keeps its words with no speaker; an empty transcript gives empty text', () => {
    expect(vttToText('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nplain words\n')).toBe('plain words');
    expect(vttToText('WEBVTT\n')).toBe('');
  });
});
