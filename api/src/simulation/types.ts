/**
 * C1 `simulation` shapes (U17 entities.md: SandboxSession, SandboxChange, ScenarioRun, Citation)
 * and the limits of the security design (BR2.1, BR3.1, BR3.3, BR2.5).
 */
import type { OwnerRef } from '@ce/db/schema';
import type { ActorRole, Assessment, ProposedChange } from '../impact-assessment/index.ts';

/** BR1.1: who may use the sandbox. */
export type SandboxRole = Extract<ActorRole, 'contributor' | 'approver' | 'admin'>;

/** U5's `ProposedChange` plus what conversion needs (plan Assumptions): owners and a create's id. */
export interface SandboxChange extends ProposedChange {
  owners?: OwnerRef[];
  /** Given by the sandbox to each create when it is made; conversion keeps it (BR2.1). */
  newItemId?: string;
  /** The item's approved version when the sandbox was made; absent on a create (BR2.2). */
  baseVersionId?: string;
}

export interface SandboxSession {
  sandboxId: string;
  userId: string;
  actorRole: SandboxRole;
  changes: SandboxChange[];
  assessment: Assessment;
  createdAt: Date;
  lastUsedAt: Date;
  expiresAt: Date;
}

export interface Citation {
  itemId: string;
  usedVersion: 'approved' | 'sandbox';
  note?: string;
}

export interface ScenarioRun {
  scenarioRunId: string;
  sandboxId: string;
  processItemId: string;
  prompt: string;
  status: 'complete' | 'unavailable';
  walkthrough?: string;
  citations: Citation[];
  citationsDropped: number;
  ranAt: Date;
}

/** Security design, limits. */
export const SIM_LIMITS = {
  changes: 20,
  title: 200,
  content: 20_000,
  prompt: 2_000,
  note: 500,
  walkthrough: 20_000,
  setItems: 50,
  setItemContent: 2_000,
  /** BR2.5: a sandbox lives this long from its last use. */
  lifetimeMs: 24 * 3_600_000,
  bodyBytes: 256 * 1024,
} as const;
