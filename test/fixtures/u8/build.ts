/**
 * U8 upload fixtures (unit-test instructions, Test data): generated text only, never real
 * organisation content. PDFs need exact cross-reference offsets and the Office files are zip
 * packages, so they are built here deterministically; `node test/fixtures/u8/build.ts` rewrites
 * the committed files. Tests may also import the builders (for example for a larger file).
 */
import { writeFileSync } from 'node:fs';
import { crc32, deflateRawSync } from 'node:zlib';

/** Planted in fixture documents; must never reach a log line, metric or dead letter (AC6.5.3). */
export const MARKER = 'U8-MARKER-DO-NOT-LOG';

// ---------- zip (OOXML packages) ----------

export interface ZipEntry {
  name: string;
  data: Buffer | string;
  deflate?: boolean;
}

/** A plain zip writer: stored or deflated entries, no extra fields, fixed 1980-01-01 times. */
export function zip(entries: ZipEntry[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, 'utf8');
    const body = e.deflate ? deflateRawSync(data) : data;
    const name = Buffer.from(e.name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(e.deflate ? 8 : 0, 8);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(e.deflate ? 8 : 0, 10);
    dir.writeUInt16LE(0x21, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(body.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(offset, 42);
    parts.push(local, name, body);
    central.push(dir, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

const RELS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_DOC =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const xml = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${body}`;
const rootRels = (target: string) =>
  xml(
    `<Relationships xmlns="${RELS_NS}"><Relationship Id="rId1" Type="${OFFICE_DOC}" Target="${target}"/></Relationships>`,
  );
const contentTypes = (overrides: [string, string][]) =>
  xml(
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      overrides.map(([p, t]) => `<Override PartName="${p}" ContentType="${t}"/>`).join('') +
      `</Types>`,
  );

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const wordDocumentXml = (paragraphs: string[]) =>
  xml(
    `<w:document xmlns:w="${W}"><w:body>` +
      paragraphs.map((p) => `<w:p><w:r><w:t xml:space="preserve">${p}</w:t></w:r></w:p>`).join('') +
      `</w:body></w:document>`,
  );

export function docx(paragraphs: string[], o: { deflate?: boolean } = {}): Buffer {
  return zip([
    {
      name: '[Content_Types].xml',
      data: contentTypes([
        [
          '/word/document.xml',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
        ],
      ]),
    },
    { name: '_rels/.rels', data: rootRels('word/document.xml') },
    { name: 'word/document.xml', data: wordDocumentXml(paragraphs), deflate: o.deflate ?? true },
  ]);
}

export function pptx(slides: string[]): Buffer {
  const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
  const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const SLIDE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide';
  return zip([
    {
      name: '[Content_Types].xml',
      data: contentTypes([
        [
          '/ppt/presentation.xml',
          'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
        ],
        ...slides.map(
          (_, i) =>
            [
              `/ppt/slides/slide${i + 1}.xml`,
              'application/vnd.openxmlformats-officedocument.presentationml.slide+xml',
            ] as [string, string],
        ),
      ]),
    },
    { name: '_rels/.rels', data: rootRels('ppt/presentation.xml') },
    {
      name: 'ppt/presentation.xml',
      data: xml(
        `<p:presentation xmlns:p="${P}" xmlns:r="${R}"><p:sldIdLst>` +
          slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join('') +
          `</p:sldIdLst></p:presentation>`,
      ),
    },
    {
      name: 'ppt/_rels/presentation.xml.rels',
      data: xml(
        `<Relationships xmlns="${RELS_NS}">` +
          slides
            .map(
              (_, i) =>
                `<Relationship Id="rId${i + 1}" Type="${SLIDE}" Target="slides/slide${i + 1}.xml"/>`,
            )
            .join('') +
          `</Relationships>`,
      ),
    },
    ...slides.map((text, i) => ({
      name: `ppt/slides/slide${i + 1}.xml`,
      data: xml(
        `<p:sld xmlns:p="${P}" xmlns:a="${A}"><p:cSld><p:spTree><p:sp><p:txBody>` +
          `<a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
      ),
      deflate: true,
    })),
  ]);
}

export function xlsx(rows: string[][]): Buffer {
  const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const SHEET = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet';
  const col = (i: number) => String.fromCharCode(65 + i);
  return zip([
    {
      name: '[Content_Types].xml',
      data: contentTypes([
        [
          '/xl/workbook.xml',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
        ],
        [
          '/xl/worksheets/sheet1.xml',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml',
        ],
      ]),
    },
    { name: '_rels/.rels', data: rootRels('xl/workbook.xml') },
    {
      name: 'xl/workbook.xml',
      data: xml(
        `<workbook xmlns="${S}" xmlns:r="${R}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: xml(
        `<Relationships xmlns="${RELS_NS}"><Relationship Id="rId1" Type="${SHEET}" Target="worksheets/sheet1.xml"/></Relationships>`,
      ),
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: xml(
        `<worksheet xmlns="${S}"><sheetData>` +
          rows
            .map(
              (cells, r) =>
                `<row r="${r + 1}">` +
                cells
                  .map((c, i) => `<c r="${col(i)}${r + 1}" t="inlineStr"><is><t>${c}</t></is></c>`)
                  .join('') +
                `</row>`,
            )
            .join('') +
          `</sheetData></worksheet>`,
      ),
      deflate: true,
    },
  ]);
}

/** A Word package whose document part inflates past the 200 MB limit (BR5.3, NFR5.8). */
export function zipBombDocx(inflatedBytes = 210 * 1024 * 1024): Buffer {
  const head = Buffer.from(`<?xml version="1.0"?><w:document xmlns:w="${W}"><w:body>`);
  return zip([
    {
      name: '[Content_Types].xml',
      data: contentTypes([
        [
          '/word/document.xml',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
        ],
      ]),
    },
    { name: '_rels/.rels', data: rootRels('word/document.xml') },
    {
      name: 'word/document.xml',
      data: Buffer.concat([head, Buffer.alloc(inflatedBytes - head.length, 0x20)]),
      deflate: true,
    },
  ]);
}

// ---------- PDF ----------

/** A PDF with exact offsets from the given object bodies (object n is `objects[n - 1]`). */
export function pdf(objects: (string | Buffer)[], trailerExtra = ''): Buffer {
  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let size = chunks[0]!.length;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(size);
    const part = Buffer.concat([
      Buffer.from(`${i + 1} 0 obj\n`, 'latin1'),
      Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1'),
      Buffer.from('\nendobj\n', 'latin1'),
    ]);
    chunks.push(part);
    size += part.length;
  });
  const xref =
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${trailerExtra} >>\nstartxref\n${size}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(chunks);
}

const stream = (content: string, dict = '') =>
  `<< /Length ${Buffer.byteLength(content, 'latin1')}${dict} >>\nstream\n${content}\nendstream`;

export function textPdf(lines: string[]): Buffer {
  const content = `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map((l) => `(${l}) Tj T*`).join(' ')} ET`;
  return pdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    stream(content),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ]);
}

/** A page holding only an image, as a scanner makes: no text to extract (no OCR, BR5.3). */
export function scannedPdf(): Buffer {
  return pdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /XObject << /Im1 5 0 R >> >> >>',
    stream('q 400 0 0 400 100 200 cm /Im1 Do Q'),
    stream(
      '\x80\x40\xc0\x20',
      ' /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8',
    ),
  ]);
}

/** A PDF whose trailer names a standard security handler: it needs a password to open. */
export function encryptedPdf(): Buffer {
  return pdf(
    [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>',
      stream('BT ET'),
      `<< /Filter /Standard /V 2 /R 3 /Length 128 /P -3904 /O <${'28bf4e5e4e758a41'.repeat(4)}> /U <${'c3a9f1d27a8b6e54'.repeat(4)}> >>`,
    ],
    ` /Encrypt 5 0 R /ID [<${'0a1b2c3d'.repeat(4)}> <${'0a1b2c3d'.repeat(4)}>]`,
  );
}

// ---------- the committed set ----------

export const SAMPLE_LINES = [
  'Generated fixture for U8 upload tests.',
  'Refunds over one hundred pounds need a second approver.',
];

export function fixtures(): Record<string, Buffer> {
  const sample = docx(SAMPLE_LINES);
  return {
    'sample.pdf': textPdf(SAMPLE_LINES),
    'sample.docx': sample,
    'sample.pptx': pptx(['Generated slide one', 'Generated slide two']),
    'sample.xlsx': xlsx([
      ['Region', 'Owner'],
      ['North', 'Generated team'],
    ]),
    'scanned.pdf': scannedPdf(),
    'password.pdf': encryptedPdf(),
    // Cut before the central directory: a damaged package.
    'truncated.docx': (() => {
      const whole = docx([...SAMPLE_LINES, MARKER], { deflate: false });
      return whole.subarray(0, Math.floor(whole.length * 0.6));
    })(),
    'zip-bomb.docx': zipBombDocx(),
  };
}

if (import.meta.main) {
  for (const [name, bytes] of Object.entries(fixtures()))
    writeFileSync(new URL(name, import.meta.url), bytes);
  console.log('U8 fixtures written');
}
