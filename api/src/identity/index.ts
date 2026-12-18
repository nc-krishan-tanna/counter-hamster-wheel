/**
 * IdentityAccess (U2): people, invitations, groups, service accounts, chat links and personal
 * data. Other modules import only from this file (C7 lint rule).
 */
export type { ServiceDeps } from '../deps.ts';
export {
  canOwn as canOwnEntry,
  check,
  effectiveRole,
  isRole,
  requireAction,
  type Action,
  type Decision,
} from './roles.ts';
export {
  approvers,
  canOwn,
  cancelInvitation,
  changeGroup,
  changeRole,
  createGroup,
  createServiceAccount,
  erasePerson,
  exportPerson,
  getMe,
  invitationForSignUp,
  invite,
  linkWorkspace,
  listGroups,
  listPeople,
  listServiceAccounts,
  loadPrincipal,
  padRefusal,
  recordChatIdentity,
  removeGroup,
  resendInvitation,
  resolveChatIdentity,
  revokeServiceAccount,
  setPersonStatus,
  signInWithPassword,
} from './services.ts';
// U3: U2's approvers inside the caller's transaction (unowned items, BR5.3, BR6.4).
export { approverIds, extractionAccount } from './repo.ts';
// U16: the chat module records a chat user's email and direct-message reference in one step.
export { findChatIdentityLink, upsertChatIdentityLink } from './repo.ts';
// U8: Admins are told when a connection fails or recovers (BR4.3).
export { activeAdminIds } from './repo.ts';
