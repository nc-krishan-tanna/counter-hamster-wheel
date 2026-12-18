/**
 * Tenancy (U2): organisations, sign-up, first run, suspension, operators, support access, and
 * the only `ce_system` connection. Other modules import only from this file (C7 lint rule).
 */
export {
  activeOrganisations,
  chatLinksForAddress,
  claimFirstRun,
  emailInUseElsewhere,
  firstRunOpen,
  listOrganisations,
  listSupportLog,
  openSupportSession,
  organisationForChatWorkspace,
  setSuspension,
  signUp,
  supportRead,
  validateAddress,
  workspaceLinkedElsewhere,
  type SignUpInput,
} from './services.ts';
export {
  addressTaken,
  findOrganisationById,
  findOrganisationRecordByAddress,
  type OrganisationRecord,
} from './repo.ts';
export { createSystemDb, freshnessOverdueOrganisations } from './system-db.ts';
export {
  createOperatorAuth,
  createOperator,
  OPERATOR_COOKIE,
  type OperatorAuth,
} from './operator-auth.ts';
