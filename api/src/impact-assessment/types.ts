/**
 * C7 `ImpactAssessment` shapes (U5 entities.md: AssessmentRequest, ProposedChange, Assessment,
 * Contradiction) and the limits of the security design (NFR5.5, BR2.1, BR2.5).
 */

export const SUBJECTS = ['proposal', 'draft', 'sandbox'] as const;
export type Subject = (typeof SUBJECTS)[number];

export const CHANGE_ACTIONS = ['create', 'update', 'archive', 'link', 'unlink'] as const;
export type ChangeAction = (typeof CHANGE_ACTIONS)[number];

export const ACTOR_ROLES = ['reader', 'contributor', 'approver', 'admin'] as const;
export type ActorRole = (typeof ACTOR_ROLES)[number];

export const RISK_LEVELS = ['low', 'medium', 'high'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

/** One change to one item, in the shape U3 applies. */
export interface ProposedChange {
  action: ChangeAction;
  /** Empty when creating. */
  itemId?: string;
  typeKey: string;
  title?: string;
  content?: string;
  /** Items the change links to or unlinks from. */
  links?: string[];
}

/** What a caller asks U5 to assess. The organisation is the request's, never the caller's input. */
export interface AssessmentRequest {
  organisationId: string;
  subject: Subject;
  subjectId?: string;
  /** The proposal's revision, owned by U6 (BR4.1); copied into the result. */
  subjectRevision?: number;
  /** Role of the person or agent who made the change (BR2.6). */
  actorRole: ActorRole;
  changes: ProposedChange[];
}

export interface Contradiction {
  itemId: string;
  explanation: string;
}

export type AssessmentStatus = 'complete' | 'contradiction-check-unavailable';

/** C1 schema `Assessment`, with the additive `assessedAt` and `subjectRevision`. */
export interface Assessment {
  status: AssessmentStatus;
  /** Absent when the status is contradiction-check-unavailable (BR5.1). */
  riskLevel?: RiskLevel;
  reasons: string[];
  directlyAffected: string[];
  oneLinkFurther: string[];
  contradictions: Contradiction[];
  assessedAt: Date;
  subjectRevision?: number;
}

/** Security design, Limits table. */
export const LIMITS = {
  changes: 20,
  title: 200,
  content: 20_000,
  searchText: 500,
  searchResults: 20,
  candidates: 50,
  candidateContent: 2_000,
  explanation: 500,
  deadlineMs: 40_000,
  bodyBytes: 256 * 1024,
} as const;
