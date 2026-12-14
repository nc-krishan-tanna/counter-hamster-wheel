/** The C3 job U6 publishes and handles: assess a proposal revision and store the result (BR4.1). */
export const REASSESS_JOB = 'proposal.reassess';

/** BR8.2: a supporter's weight by the role they held when they supported. */
export const ROLE_WEIGHT = { admin: 3, approver: 2, contributor: 1, reader: 1 } as const;

/** Limits of the requirement text (NFR5.5): reasons and comments are cut here, never trusted. */
export const TEXT_LIMITS = { reason: 10_000, comment: 10_000, question: 2_000 } as const;
