/**
 * W4 turn the sandbox into proposals (BR4.1 to BR4.4; AC3.8.3). One organisation transaction
 * raises one proposal per changed item through the proposal path's inside-a-transaction part
 * (each with the call's key plus its position, so keys are stable) and deletes the sandbox with its
 * runs; any refusal rolls everything back. A repeat of the call is answered from the proposals
 * already raised under its keys, before the sandbox is looked up, so a closed sandbox still
 * answers its own repeat.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import { notFound, ProblemError, type FieldError } from '../domain/errors.ts';
import { proposeInTransaction, type ProposalInput } from '../domain/propose.ts';
import type { Assessment } from '../impact-assessment/index.ts';
import { KnowledgeGraphReader } from '../knowledge-graph/index.ts';
import { findProposalByKey, IdempotencyKeyConflict, type ProposalRow } from '../repo/proposals.ts';
import { deleteSandbox, openSandbox } from './repo.ts';
import { requireSandboxUser } from './sandbox.ts';
import type { SandboxChange } from './types.ts';

export interface ConvertDeps {
  db: Db;
  log: (line: Record<string, unknown>) => void;
  now: () => Date;
}

export interface Converted {
  proposals: ProposalRow[];
  /** The sandbox's stored assessment; absent on a repeat, because the sandbox is gone (BR4.3). */
  assessment?: Assessment;
}

const LINK_TYPE = 'relates-to';

const reasonSchema = z.object({ reason: z.string() });

/** BR4.1: each action becomes the kind of proposal that expresses it. */
function toProposal(c: SandboxChange, reason: string): ProposalInput {
  const links = (c.links ?? []).map((toItemId) => ({ toItemId, linkType: LINK_TYPE }));
  switch (c.action) {
    case 'create':
      return {
        kind: 'create',
        reason,
        changes: {
          ...(c.title !== undefined ? { title: c.title } : {}),
          type: c.typeKey,
          ...(c.content !== undefined ? { content: c.content } : {}),
          ...(c.owners ? { owners: c.owners } : {}),
          ...(links.length > 0 ? { addLinks: links } : {}),
        },
      };
    case 'update':
      return {
        kind: 'change',
        ...(c.itemId ? { itemId: c.itemId } : {}),
        ...(c.baseVersionId ? { baseVersionId: c.baseVersionId } : {}),
        reason,
        changes: {
          ...(c.title ? { title: c.title } : {}),
          ...(c.content ? { content: c.content } : {}),
          ...(links.length > 0 ? { addLinks: links } : {}),
        },
      };
    case 'archive':
      return {
        kind: 'change',
        ...(c.itemId ? { itemId: c.itemId } : {}),
        ...(c.baseVersionId ? { baseVersionId: c.baseVersionId } : {}),
        reason,
        changes: { status: 'archived' },
      };
    case 'link':
    case 'unlink':
      return {
        kind: c.action === 'link' ? 'add-link' : 'remove-link',
        ...(c.itemId ? { itemId: c.itemId } : {}),
        ...(c.baseVersionId ? { baseVersionId: c.baseVersionId } : {}),
        reason,
        changes: c.action === 'link' ? { addLinks: links } : { removeLinks: links },
      };
  }
}

/** The request hash of one proposal: the sandbox, the reason and the position (BR4.3). */
const hashOf = (sandboxId: string, reason: string, position: number) =>
  createHash('sha256').update(`${sandboxId}\n${reason}\n${position}`).digest('hex');

export function createConverter(deps: ConvertDeps) {
  /** Positions 0, 1, 2 ... under the key until none is found; undefined when none was raised. */
  async function replayOf(
    trx: OrgTransaction,
    principal: Principal,
    sandboxId: string,
    reason: string,
    key: string,
  ): Promise<ProposalRow[] | undefined> {
    const found: ProposalRow[] = [];
    for (let i = 0; ; i += 1) {
      const hit = await findProposalByKey(
        trx,
        principal.id,
        `${key}:${i}`,
        hashOf(sandboxId, reason, i),
      );
      if (!hit) return found.length > 0 ? found : undefined;
      found.push(hit.proposal);
    }
  }

  /** BR4.4: every changed item must still be at the version the sandbox was made against. */
  async function checkBases(trx: OrgTransaction, changes: SandboxChange[]) {
    const ids = changes.flatMap((c) => (c.baseVersionId && c.itemId ? [c.itemId] : []));
    const current = new Map(
      (await KnowledgeGraphReader.getItems(trx, ids)).flatMap((r) =>
        'currentVersionId' in r ? [[r.itemId, r.currentVersionId] as const] : [],
      ),
    );
    const errors: FieldError[] = [];
    changes.forEach((c, i) => {
      if (c.baseVersionId && c.itemId && current.get(c.itemId) !== c.baseVersionId)
        errors.push({
          field: `changes.${i}.itemId`,
          message: 'This item changed since the sandbox was made.',
        });
    });
    if (errors.length > 0) throw new ProblemError('proposal-out-of-date', errors);
  }

  return async function convertSandbox(
    principal: Principal,
    sandboxId: string,
    input: unknown,
    idempotencyKey: string,
  ): Promise<Converted> {
    requireSandboxUser(principal);
    const parsed = reasonSchema.safeParse(input);
    const reason = parsed.success ? parsed.data.reason.trim() : '';
    if (!reason)
      throw new ProblemError('validation-failed', [
        { field: 'reason', message: 'Give a reason for the change.' },
      ]);

    try {
      return await withOrganisation(deps.db, principal.organisationId, async (trx) => {
        const replay = await replayOf(trx, principal, sandboxId, reason, idempotencyKey);
        if (replay) return { proposals: replay };
        const session = await openSandbox(trx, sandboxId, principal.id, deps.now());
        if (!session) {
          // A concurrent call with the same key may have just closed it: answer as its repeat.
          const late = await replayOf(trx, principal, sandboxId, reason, idempotencyKey);
          if (late) return { proposals: late };
          throw notFound();
        }
        await checkBases(trx, session.changes);
        const proposals: ProposalRow[] = [];
        for (const [i, change] of session.changes.entries())
          proposals.push(
            await proposeInTransaction(trx, principal, toProposal(change, reason), {
              idempotencyKey: `${idempotencyKey}:${i}`,
              channel: 'web',
              requestHash: hashOf(sandboxId, reason, i),
              // U6 BR4.1: the sandbox's own assessment is stored; no assessment job is queued.
              assessment: session.assessment,
              ...(change.newItemId ? { createItemId: change.newItemId } : {}),
            }),
          );
        await deleteSandbox(trx, sandboxId);
        deps.log({
          msg: 'sandbox converted',
          organisationId: principal.organisationId,
          sandboxId,
          proposals: proposals.length,
        });
        return { proposals, assessment: session.assessment };
      });
    } catch (error) {
      if (error instanceof IdempotencyKeyConflict) throw new ProblemError('conflict');
      throw error;
    }
  };
}
