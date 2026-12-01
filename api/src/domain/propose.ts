/**
 * Raising a proposal (W1 create, W2 change or link, W3 through MCP). Nothing goes live here
 * (BR1.1): the proposal is recorded open, after the checks of BR1.2 to BR1.6 and BR5.1.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { ProposalChanges } from '@ce/db/schema';
import { canPropose, type Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import { checkProposalChange, KnowledgeGraphReader } from '../knowledge-graph/index.ts';
import {
  findProposalByKey,
  IdempotencyKeyConflict,
  insertProposal,
  type ProposalRow,
} from '../repo/proposals.ts';
import { ProblemError, notFound, type FieldError } from './errors.ts';
import { isUuid, validateShape } from './proposal-schema.ts';

export interface ProposalInput {
  kind: string;
  itemId?: string;
  baseVersionId?: string;
  reason: string;
  changes: ProposalChanges;
}

export interface ProposeOptions {
  idempotencyKey: string;
  /**
   * The channel the request came through. shortcut: no column records it; the version's system
   * source derives it from the origin (people use the web page, agents MCP). Store it when people
   * get API tokens (U2).
   */
  channel: 'web' | 'mcp';
}

/** Same key, same request: stable over key order and surrounding whitespace (BR1.7). */
export function requestHash(input: ProposalInput): string {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value)
              .filter(([, v]) => v !== undefined)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, v]) => [k, canonical(v)]),
          )
        : typeof value === 'string'
          ? value.trim()
          : value;
  const { kind, itemId, baseVersionId, reason, changes } = input;
  return createHash('sha256')
    .update(JSON.stringify(canonical({ kind, itemId, baseVersionId, reason, changes })))
    .digest('hex');
}

export async function propose(
  db: Db,
  principal: Principal,
  input: ProposalInput,
  options: ProposeOptions,
): Promise<ProposalRow> {
  if (!canPropose(principal)) throw new ProblemError('forbidden');
  const hash = requestHash(input);
  try {
    return await withOrganisation(db, principal.organisationId, async (trx) => {
      const replay = await findProposalByKey(trx, principal.id, options.idempotencyKey, hash);
      if (replay) return replay.proposal;

      const shape = validateShape(input);
      if (shape.errors.length > 0) throw new ProblemError('validation-failed', shape.errors);
      const errors = await validateAgainstData(trx, input, shape.changes);
      if (errors.length > 0) throw new ProblemError('validation-failed', errors);

      const isCreate = input.kind === 'create';
      const { proposal } = await insertProposal(trx, {
        kind: input.kind,
        itemId: isCreate ? randomUUID() : (input.itemId ?? ''),
        baseVersionId: isCreate ? null : (input.baseVersionId ?? null),
        changes: shape.changes,
        reason: input.reason.trim(),
        origin: principal.kind === 'user' ? 'person' : 'ai-agent',
        proposerKind: principal.kind,
        proposerId: principal.id,
        idempotencyKey: options.idempotencyKey,
        requestHash: hash,
      });
      return proposal;
    });
  } catch (error) {
    if (error instanceof IdempotencyKeyConflict) throw new ProblemError('conflict');
    throw error;
  }
}

/**
 * Checks that need the organisation's data: the item and base version (U1), then U3's checks of
 * type fields, owners, applies-to, links and context fields (NFR5.3).
 */
async function validateAgainstData(
  trx: OrgTransaction,
  input: ProposalInput,
  changes: ProposalChanges,
): Promise<FieldError[]> {
  const errors: FieldError[] = [];
  const isCreate = input.kind === 'create';
  // Shape validation guarantees both for every kind but create.
  const itemId = input.itemId ?? '';
  const [item] = isCreate || !isUuid(itemId) ? [] : await KnowledgeGraphReader.items(trx, [itemId]);
  if (!isCreate && !item) throw notFound();
  const base = isCreate
    ? undefined
    : await KnowledgeGraphReader.version(trx, input.baseVersionId ?? '');
  if (!isCreate && (!base || base.itemId !== itemId)) {
    errors.push({ field: 'baseVersionId', message: 'Must be a version of this item.' });
  }
  errors.push(
    ...(await checkProposalChange(trx, {
      kind: input.kind,
      itemId,
      changes,
      item,
      base: base && base.itemId === itemId ? base : undefined,
    })),
  );
  return errors;
}
