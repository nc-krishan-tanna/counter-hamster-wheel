/**
 * The contract check (BR1.1, BR1.2), run by `api` and `worker` at start-up on every registry entry,
 * and by the sync on every fetched document. A refusal carries a plain reason, never a stack trace;
 * one refused kind never stops the others.
 */
import { z } from 'zod';
import {
  changeSchema,
  credentialFieldSchema,
  exportImportSchema,
  fetchedDocumentSchema,
  MAX_PUSH_CHANGES,
  OPERATIONS,
  PUSH_MODES,
  PUSH_SETUPS,
  SCOPE_KINDS,
  SUPPORTED_CONTRACT_VERSIONS,
  type Change,
  type Connector,
  type FetchedDocument,
} from './contract.ts';

export interface Refusal {
  /** Null when the entry has no usable kindId: it cannot be recorded as a kind. */
  kindId: string | null;
  reason: string;
}

export interface CheckResult {
  available: Connector[];
  refused: Refusal[];
}

const KIND_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const isFunction = (value: unknown) => typeof value === 'function';

/** The reasons an entry breaks the contract (empty when it follows it). */
function problems(entry: Record<string, unknown>, manifest: Record<string, unknown>): string[] {
  const out: string[] = [];
  const version = manifest.contractVersion;
  if (!SUPPORTED_CONTRACT_VERSIONS.includes(version as number))
    out.push(
      `contractVersion ${String(version)} is not supported (supported: ${SUPPORTED_CONTRACT_VERSIONS.join(', ')})`,
    );
  if (
    typeof manifest.displayName !== 'string' ||
    !manifest.displayName ||
    manifest.displayName.length > 80
  )
    out.push('displayName must be 1 to 80 characters');
  for (const op of OPERATIONS.filter((o) => o.requiredWhen === 'always'))
    if (!isFunction(entry[op.name])) out.push(`the operation ${op.name} is missing`);

  const push = manifest.pushMode;
  if (!PUSH_MODES.includes(push as never)) out.push(`pushMode ${String(push)} is not valid`);
  for (const mode of ['webhook', 'listen'] as const) {
    if (push !== mode) continue;
    const needed = OPERATIONS.filter((o) => o.requiredWhen === mode).map((o) => o.name);
    const missing = needed.filter((name) => !isFunction(entry[name]));
    if (missing.length > 0) {
      const list =
        needed.length > 1 ? `${needed.slice(0, -1).join(', ')} and ${needed.at(-1)}` : needed[0];
      out.push(`push mode ${mode} needs ${list}; missing: ${missing.join(', ')}`);
    }
  }

  const setup = manifest.pushSetup;
  if (setup !== undefined && !PUSH_SETUPS.includes(setup as never))
    out.push(`pushSetup ${String(setup)} is not valid: ${PUSH_SETUPS.join(' or ')}`);

  const scopes = manifest.scopeKinds;
  if (
    !Array.isArray(scopes) ||
    scopes.length === 0 ||
    !scopes.every((s) => SCOPE_KINDS.includes(s as never))
  )
    out.push(`scopeKinds is not valid: one or more of ${SCOPE_KINDS.join(', ')}`);
  const fields = manifest.credentialFields;
  if (
    !Array.isArray(fields) ||
    fields.length > 20 ||
    !fields.every((f) => credentialFieldSchema.safeParse(f).success)
  )
    out.push('credentialFields is not valid: each needs a name, a label and secret true or false');
  // U13: an export upload needs a reader for it.
  if (manifest.exportImport !== undefined) {
    if (!exportImportSchema.safeParse(manifest.exportImport).success)
      out.push('exportImport is not valid: it needs a label, media types and a positive maxBytes');
    if (!isFunction(entry.readExport))
      out.push('exportImport needs readExport; missing: readExport');
  }
  return out;
}

/** Checks every entry; the first of a duplicated kindId wins. */
export function checkRegistry(entries: readonly unknown[]): CheckResult {
  const result: CheckResult = { available: [], refused: [] };
  const taken = new Set<string>();
  for (const raw of entries) {
    if (!raw || typeof raw !== 'object') {
      result.refused.push({ kindId: null, reason: 'the registry entry is not a connector' });
      continue;
    }
    const entry = raw as Record<string, unknown>;
    const manifest = (entry.manifest ?? {}) as Record<string, unknown>;
    const kindId = manifest.kindId;
    if (kindId === undefined || kindId === null || kindId === '') {
      result.refused.push({ kindId: null, reason: 'kindId is missing' });
      continue;
    }
    if (
      typeof kindId !== 'string' ||
      kindId.length < 3 ||
      kindId.length > 40 ||
      !KIND_ID.test(kindId)
    ) {
      result.refused.push({
        kindId: null,
        reason: `kindId ${JSON.stringify(String(kindId)).slice(0, 60)} must be lowercase kebab-case, 3 to 40 characters`,
      });
      continue;
    }
    if (taken.has(kindId)) {
      result.refused.push({
        kindId,
        reason: `kindId ${kindId} is already taken by another connector`,
      });
      continue;
    }
    taken.add(kindId);
    const found = problems(entry, manifest);
    if (found.length > 0) result.refused.push({ kindId, reason: found.join('; ').slice(0, 500) });
    else result.available.push(raw as Connector);
  }
  return result;
}

export type DocumentCheck =
  { ok: true; doc: FetchedDocument } | { ok: false; code: 'contract-violation'; fields: string[] };

/** U12 BR5.7: a push's `changes`, all C4 changes and at most 100, or refused whole (with a count). */
export function checkPushChanges(
  changes: unknown,
): { ok: true; changes: Change[] } | { ok: false; count: number } {
  if (changes === undefined) return { ok: true, changes: [] };
  const count = Array.isArray(changes) ? changes.length : 0;
  if (!Array.isArray(changes) || count > MAX_PUSH_CHANGES) return { ok: false, count };
  const parsed = z.array(changeSchema).safeParse(changes);
  return parsed.success ? { ok: true, changes: parsed.data } : { ok: false, count };
}

/** BR1.2 at run time: the field names that failed only, never the values (NFR6.1). */
export function checkDocument(doc: unknown): DocumentCheck {
  const parsed = fetchedDocumentSchema.safeParse(doc);
  if (parsed.success) return { ok: true, doc: parsed.data };
  return {
    ok: false,
    code: 'contract-violation',
    fields: [...new Set(parsed.error.issues.map((i) => i.path.map(String).join('.') || '(root)'))],
  };
}
