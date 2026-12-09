/**
 * Text extraction with `ce-extract` (security design, Uploads and extraction; NFR5.8, NFR10.3),
 * shared by uploads (U8 W8) and raw-only connector documents (U11 BR4.1, NFR6.8). The tool runs in
 * a fresh scratch folder with an empty environment (never a shell), is killed after `killAfterMs`,
 * and must answer with one JSON line; anything else is `damaged`.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UNREADABLE_REASONS } from '@ce/api/ingestion/wire';

/** BR5.3: the tool is killed after this long. */
export const EXTRACT_KILL_MS = 60_000;
/** Where the worker image installs the tool (infrastructure design). */
export const EXTRACT_BINARY = '/usr/local/bin/ce-extract';

export type UnreadableReason = (typeof UNREADABLE_REASONS)[number];
export type Extracted = { ok: true; text: string } | { ok: false; reason: UnreadableReason };

export interface ExtractOptions {
  binary?: string;
  killAfterMs?: number;
  /** Parent of the per-file scratch folders (default: the system temporary folder). */
  scratchRoot?: string;
}

/** A fresh scratch folder, by its canonical path (the tool refuses paths that resolve elsewhere). */
export async function scratchFolder(scratchRoot?: string) {
  return realpath(await mkdtemp(join(scratchRoot ?? tmpdir(), 'ce-extract-')));
}

/** Runs the tool once on `<folder>/input`; resolves with its answer, or `damaged`. */
export function runTool(binary: string, folder: string, killAfterMs: number): Promise<Extracted> {
  const input = join(folder, 'input');
  const output = join(folder, 'output.json');
  const damaged: Extracted = { ok: false, reason: 'damaged' };
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(binary, [input, output], { cwd: folder, env: {}, stdio: 'ignore' });
    } catch {
      return resolve(damaged);
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), killAfterMs);
    child.on('error', () => {
      clearTimeout(timer);
      resolve(damaged);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code !== 0) return resolve(damaged);
      readFile(output, 'utf8')
        .then((line) => {
          const answer = JSON.parse(line) as Record<string, unknown>;
          if (answer.ok === true && typeof answer.text === 'string')
            return resolve({ ok: true, text: answer.text });
          if (answer.ok === false && UNREADABLE_REASONS.includes(answer.reason as UnreadableReason))
            return resolve({ ok: false, reason: answer.reason as UnreadableReason });
          resolve(damaged);
        })
        .catch(() => resolve(damaged));
    });
  });
}

/** Extracts the text of `bytes`; the scratch folder is created and removed here. */
export async function extractText(bytes: Uint8Array, o: ExtractOptions = {}): Promise<Extracted> {
  const folder = await scratchFolder(o.scratchRoot);
  try {
    await writeFile(join(folder, 'input'), bytes);
    return await runTool(o.binary ?? EXTRACT_BINARY, folder, o.killAfterMs ?? EXTRACT_KILL_MS);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
