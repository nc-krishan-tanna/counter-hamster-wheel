/**
 * C1 problem codes (RFC 9457). `detail` is fixed per code, never built from request content
 * (NFR6.1). `precondition-failed` is an additive C1 code for the `412` of a stale If-Match.
 */
export const PROBLEMS = {
  unauthenticated: {
    status: 401,
    title: 'Unauthenticated',
    detail: 'Sign in or send a valid token.',
  },
  forbidden: { status: 403, title: 'Forbidden', detail: 'You are not allowed to do this.' },
  'not-an-approver': {
    status: 403,
    title: 'Not an approver',
    detail: 'Only a human owner of the item can decide on this proposal.',
  },
  'not-found': { status: 404, title: 'Not found', detail: 'Nothing was found at this address.' },
  'validation-failed': {
    status: 422,
    title: 'Validation failed',
    detail: 'Some fields are missing or not valid; see errors.',
  },
  'reason-required': {
    status: 422,
    title: 'Reason required',
    detail: 'A reason is needed to reject a proposal.',
  },
  'proposal-out-of-date': {
    status: 409,
    title: 'Proposal out of date',
    detail:
      'The item changed since this proposal was made; raise it again against the current version.',
  },
  'already-decided': {
    status: 409,
    title: 'Already decided',
    detail: 'This proposal has already been decided.',
  },
  conflict: {
    status: 409,
    title: 'Conflict',
    detail: 'This idempotency key was already used for a different request.',
  },
  'precondition-failed': {
    status: 412,
    title: 'Precondition failed',
    detail: 'The proposal changed since you loaded it; reload and try again.',
  },
  // U2 (functional spec, Errors).
  'rate-limited': {
    status: 429,
    title: 'Rate limited',
    detail: 'Too many attempts; try again later.',
  },
  'organisation-suspended': {
    status: 403,
    title: 'Organisation suspended',
    detail: 'This organisation is suspended. Contact the service operator.',
  },
  'address-taken': {
    status: 409,
    title: 'Address taken',
    detail: 'This address is taken; choose another.',
  },
  'address-reserved': {
    status: 422,
    title: 'Address reserved',
    detail: 'This address is reserved; choose another.',
  },
  // U5 (C1 additive): a request body over the route's limit (POST /assessments: 256 KB).
  'payload-too-large': {
    status: 413,
    title: 'Payload too large',
    detail: 'The request body is larger than this address accepts.',
  },
  // U8 (C1 additive): built-in, removed or disabled connections, and accounts already connected.
  'connection-conflict': {
    status: 409,
    title: 'Connection conflict',
    detail:
      'This connection cannot do that now: it is built in, removed or disabled, or its account is already connected.',
  },
  // U14 (C1 additive, BR5.6): a conversation holds at most 200 messages.
  'conversation-full': {
    status: 409,
    title: 'Conversation full',
    detail: 'This conversation has reached 200 messages; start a new one.',
  },
  // U9 (C1 additive, BR6.7, NFR10.2): an extraction run or statement in the wrong state, and a
  // document lease that lapsed or was taken over.
  'extraction-conflict': {
    status: 409,
    title: 'Extraction conflict',
    detail: 'This extraction run, statement or subject is not in a state for this.',
  },
  'lease-lost': {
    status: 409,
    title: 'Lease lost',
    detail: 'This extraction run no longer holds its document; nothing was written.',
  },
  // U16 (C1 additive, BR6.3): a notification whose direct message was already sent.
  'already-sent': {
    status: 409,
    title: 'Already sent',
    detail: 'This notification was already sent by direct message.',
  },
  'dependency-unavailable': {
    status: 503,
    title: 'Dependency unavailable',
    detail: 'A service this needs is unavailable; try again.',
  },
  internal: {
    status: 500,
    title: 'Internal error',
    detail: 'Something went wrong; nothing was changed. Try again.',
  },
} as const;

export type ProblemCode = keyof typeof PROBLEMS;

export interface FieldError {
  field: string;
  message: string;
  /** U4: a fixed reason code for the field (`invalid-endpoint`, `address-not-allowed`). */
  code?: string;
}

/** Fixed `detail` texts that replace a code's default for one situation (never request content). */
export const DETAILS = {
  emailCantBeInvited: "This email can't be invited; ask the person for another address.",
  alreadyAMember: 'This email already has an account in this organisation.',
  lastAdmin: 'The organisation needs at least one active person whose own role is Admin.',
  groupNotEmpty: 'A group always has at least one member; delete the group instead.',
  groupOwnsItems: 'This group owns current items; give them other owners first.',
  workspaceLinked: 'This workspace is already linked to another organisation.',
  stillActive: 'Deactivate the person before erasing their personal data.',
  reasonNeeded: 'A reason is required.',
  signInRefused:
    'Sign-in failed. Check your email and password, or ask an Admin for an invitation.',
  // U13 BR6.5, BR5.1.
  exportsOnly: 'this connection imports export files only',
  exportOpen: 'finish or wait for the open import first',
  // U14 BR5.4: the conflict of a second reply to an impact message.
  alreadyReplied: 'This change already has its answer.',
} as const;

export class ProblemError extends Error {
  readonly code: ProblemCode;
  readonly status: number;
  readonly errors: FieldError[];
  readonly detail: string;
  /** Seconds, for a `rate-limited` answer's Retry-After header. */
  retryAfter?: number;
  constructor(
    code: ProblemCode,
    errors: FieldError[] = [],
    detail?: (typeof DETAILS)[keyof typeof DETAILS],
  ) {
    super(PROBLEMS[code].title);
    this.code = code;
    this.status = PROBLEMS[code].status;
    this.errors = errors;
    this.detail = detail ?? PROBLEMS[code].detail;
  }
}

export const notFound = () => new ProblemError('not-found');

/** The RFC 9457 body for a problem (shared by the HTTP error handler and MCP tool errors). */
export function problemBody(error: ProblemError, instance?: string) {
  const p = PROBLEMS[error.code];
  return {
    type: `about:blank#${error.code}`,
    title: p.title,
    status: p.status,
    detail: error.detail,
    code: error.code,
    ...(instance ? { instance } : {}),
    ...(error.errors.length > 0 ? { errors: error.errors } : {}),
  };
}
