/**
 * Reading one document (W6; BR4.1 to BR4.6, NFR4.12, NFR10.9). The externalId says whom to read it
 * as: `file:<person>:<fileId>` (listing.ts) or `meet:<organiser>:<documentId>` (meet.ts); that
 * person is confirmed in the Workspace first. Residual risk: fetchDocument gets no scopes, so it
 * cannot check that person against the chosen scopes; ids come from this connector's own listing,
 * kept by U8, and a forged id could read as any active Workspace person. Docs and Slides are read as Google's plain-text
 * export, Sheets tab by tab, text and Markdown as stored; other types are refused for now (BR4.4).
 * Any refusal concerns this document alone.
 */
import { MAX_RAW_BYTES, MAX_TEXT_CHARS, type FetchedDocument } from '../contract.ts';
import { getJson, getMedia, MEDIA_LIMIT_BYTES, path } from './client.ts';
import { isRefusal, MESSAGES, notSupported } from './errors.ts';
import {
  driveFileSchema,
  MIME_DOC,
  MIME_SHEET,
  MIME_SLIDES,
  spreadsheetSchema,
  valueRangesSchema,
  type DriveFileView,
} from './schemas.ts';
import { confirm, FILE_FIELDS } from './subjects.ts';
import { tokenFor, type Session } from './token.ts';

const TEXT_TYPES = new Set(['text/plain', 'text/markdown']);
const decode = (bytes: Uint8Array) => new TextDecoder('utf-8').decode(bytes);

function parseId(externalId: string) {
  const [, kind, actAs, id] = /^(file|meet):([^:]+@[^:]+):([^:]+)$/.exec(externalId) ?? [];
  if (!kind || !actAs || !id) return null;
  return { kind: kind as 'file' | 'meet', actAs: actAs.toLowerCase(), id };
}

/** BR4.6: the file's details, or `gone` when it is trashed, missing or hidden from its reader. */
async function details(s: Session, actAs: string, fileId: string, gone: string) {
  let file: DriveFileView;
  try {
    file = await getJson(
      s.ctx,
      {
        host: 'drive',
        path: path`/drive/v3/files/${fileId}`,
        query: { fields: FILE_FIELDS, supportsAllDrives: true },
        token: await tokenFor(s, actAs),
      },
      'drive.files.get',
      driveFileSchema,
    );
  } catch (error) {
    if (isRefusal(error, 404) || isRefusal(error, 403)) throw notSupported(gone);
    throw error;
  }
  if (file.trashed) throw notSupported(gone);
  return file;
}

/** BR4.1: Google's own plain-text export. */
async function exportText(s: Session, actAs: string, fileId: string) {
  try {
    const bytes = await getMedia(
      s.ctx,
      {
        host: 'drive',
        path: path`/drive/v3/files/${fileId}/export`,
        query: { mimeType: 'text/plain' },
        token: await tokenFor(s, actAs),
      },
      'drive.files.export',
      () => notSupported(MESSAGES.exportTooLarge),
    );
    return decode(bytes);
  } catch (error) {
    if (isRefusal(error, 403)) throw notSupported(MESSAGES.exportTooLarge);
    throw error;
  }
}

/** BR4.2: every tab, `## <tab>` then its rows, cells joined by tabs; at most 5,000,000 characters. */
async function sheetText(s: Session, actAs: string, fileId: string) {
  const token = await tokenFor(s, actAs);
  const sheet = await getJson(
    s.ctx,
    {
      host: 'sheets',
      path: path`/v4/spreadsheets/${fileId}`,
      query: { fields: 'sheets.properties.title' },
      token,
    },
    'sheets.spreadsheets.get',
    spreadsheetSchema,
  );
  const titles = sheet.sheets.map((t) => t.properties.title);
  if (titles.length === 0) return '';
  const values = await getJson(
    s.ctx,
    {
      host: 'sheets',
      path: `${path`/v4/spreadsheets/${fileId}`}/values:batchGet`,
      query: {
        ranges: titles.map((t) => `'${t.replace(/'/g, "''")}'`),
        valueRenderOption: 'FORMATTED_VALUE',
      },
      token,
    },
    'sheets.values.batchGet',
    valueRangesSchema,
    MEDIA_LIMIT_BYTES,
  );
  const lines: string[] = [];
  let length = 0;
  const add = (line: string) => {
    length += line.length + 1;
    if (length > MAX_TEXT_CHARS + 1) throw notSupported(MESSAGES.sheetTooLarge);
    lines.push(line);
  };
  titles.forEach((title, i) => {
    add(`## ${title}`);
    for (const row of values.valueRanges[i]?.values ?? [])
      add(row.map((cell) => (cell === null || cell === undefined ? '' : String(cell))).join('\t'));
  });
  return lines.join('\n');
}

/** BR4.3: the stored bytes, refused past 25 MB before downloading and while reading. */
async function storedFile(s: Session, actAs: string, file: DriveFileView) {
  const tooLarge = () => notSupported(MESSAGES.fileTooLarge);
  if ((file.size ?? 0) > MAX_RAW_BYTES) throw tooLarge();
  const raw = await getMedia(
    s.ctx,
    {
      host: 'drive',
      path: path`/drive/v3/files/${file.fileId}`,
      query: { alt: 'media', supportsAllDrives: true },
      token: await tokenFor(s, actAs),
    },
    'drive.files.media',
    tooLarge,
  );
  return { text: decode(raw), raw, mediaType: file.mimeType };
}

const common = (externalId: string, file: DriveFileView) => ({
  externalId,
  title: file.name.slice(0, 500),
  url: file.webViewLink?.slice(0, 2_000) ?? null,
  sourceTimestamp: file.modifiedTime,
});

export async function fetchDocument(s: Session, externalId: string): Promise<FetchedDocument> {
  const ref = parseId(externalId);
  const gone = ref?.kind === 'meet' ? MESSAGES.transcriptGone : MESSAGES.gone;
  if (!ref || !(await confirm(s, ref.actAs))) throw notSupported(gone);

  const file = await details(s, ref.actAs, ref.id, gone);
  if (ref.kind === 'meet')
    // BR4.5: U8's sensitive-content policy decides what is kept, so no raw bytes.
    return {
      ...common(externalId, file),
      kind: 'transcript',
      author: ref.actAs.slice(0, 200),
      text: await exportText(s, ref.actAs, file.fileId),
    };

  const base = {
    ...common(externalId, file),
    kind: 'document' as const,
    author: file.lastModifyingUser?.slice(0, 200) ?? null,
  };
  if (file.mimeType === MIME_DOC || file.mimeType === MIME_SLIDES)
    return { ...base, text: await exportText(s, ref.actAs, file.fileId) };
  if (file.mimeType === MIME_SHEET)
    return { ...base, text: await sheetText(s, ref.actAs, file.fileId) };
  if (TEXT_TYPES.has(file.mimeType)) return { ...base, ...(await storedFile(s, ref.actAs, file)) };
  throw notSupported(MESSAGES.notReadYet(file.mimeType));
}
