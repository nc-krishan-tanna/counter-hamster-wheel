/**
 * Kysely table types for the U1 data model (functional design `entities.md`). Column names are
 * the database's own; jsonb columns are written as JSON text and read back parsed.
 */
import type { ColumnType, Generated } from 'kysely';

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type CreatedAt = ColumnType<Date, Date | string | undefined, never>;
type Json<T> = ColumnType<T, string, string>;
type Immutable<T> = ColumnType<T, T, never>;

/** The built-in item types (U3 BR1.1); organisations add their own in `item_types`. */
export const ITEM_TYPES = [
  'business-rule-or-policy',
  'process',
  'glossary-term',
  'person',
  'team',
  'system',
  'decision',
  'context',
] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

/** The built-in link types new links may use (U3 BR3.1); `applies-to` is retired. */
export const LINK_TYPES = [
  'governs',
  'part-of',
  'depends-on',
  'owned-by',
  'relates-to',
  'supersedes',
  'in-context',
] as const;
export type LinkType = (typeof LINK_TYPES)[number];

export const APPROVAL_RULES = [
  'item-owners-only',
  'item-or-context-owners',
  'context-owners-only',
] as const;
export type ApprovalRule = (typeof APPROVAL_RULES)[number];

/** U3 BR8.5: who a rule covers (people, groups or roles) and its exceptions (people or groups). */
export interface AppliesTo {
  include: { kind: 'user' | 'group' | 'role'; ref: string }[];
  except?: { kind: 'user' | 'group'; ref: string }[];
}

/** U3 entities ItemType.fields. */
export interface TypeField {
  key: string;
  label: string;
  kind: 'text' | 'long-text' | 'number' | 'date' | 'choice' | 'person' | 'item';
  required: boolean;
  choices?: string[];
}

/** What a person may raise; `reassess` is the system's context re-assess request (U6 BR8.3). */
export const PROPOSAL_KINDS = ['create', 'change', 'add-link', 'remove-link'] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number] | 'reassess';

export type ProposalStatus =
  'open' | 'changes-requested' | 'approved' | 'rejected' | 'withdrawn' | 'out-of-date';

export interface OwnerRef {
  kind: 'user' | 'group' | 'agent';
  ref_id: string;
}

export interface Source {
  kind: 'system' | 'manual';
  title: string;
  url?: string;
  author?: string;
  channel?: 'web' | 'mcp';
  recordedAt?: string;
  /** U3 BR8.1: an excerpt of the original, shown only to readers the source is visible to. */
  excerpt?: string;
  /** U3 BR8.1: under the keep-raw-admin-only policy, only Admins see this source's excerpt. */
  adminOnly?: boolean;
}

export const ROLES = ['Reader', 'Contributor', 'Approver', 'Admin'] as const;
export type Role = (typeof ROLES)[number];

export interface OrganisationsTable {
  organisation_id: Generated<string>;
  name: string;
  address: string;
  status: Generated<'active' | 'suspended'>;
  created_at: CreatedAt;
  suspended_reason: string | null;
  hosting_region: string | null;
  setup_completed_at: Timestamp | null;
  /** U19 (CC8): the first-run setup guide, finished or at a step (1 to 4). */
  setup_guide_completed_at: ColumnType<Date | null, Date | string | null | undefined, Date | null>;
  setup_guide_step: ColumnType<number | null, number | null | undefined, number | null>;
}

export interface UserTable {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image: string | null;
  createdAt: CreatedAt;
  updatedAt: Timestamp;
  organisation_id: string;
  role: Generated<string>;
  status: Generated<string>;
  deactivated_at: Timestamp | null;
  erased_at: Timestamp | null;
}

export interface SessionTable {
  id: string;
  expiresAt: Timestamp;
  token: string;
  createdAt: CreatedAt;
  updatedAt: Timestamp;
  ipAddress: string | null;
  userAgent: string | null;
  userId: string;
}

export interface AccountTable {
  id: string;
  accountId: string;
  providerId: string;
  userId: string;
  password: string | null;
  createdAt: CreatedAt;
  updatedAt: Timestamp;
}

export interface VerificationTable {
  id: string;
  identifier: string;
  value: string;
  expiresAt: Timestamp;
}

export type InvitationStatus = 'pending' | 'accepted' | 'cancelled';

export interface InvitationsTable {
  invitation_id: Generated<string>;
  organisation_id: string;
  email: string | null;
  role: Role;
  status: Generated<InvitationStatus>;
  invited_by: string;
  created_at: CreatedAt;
  expires_at: Timestamp;
  accepted_user_id: string | null;
}

export interface ChatWorkspaceLinksTable {
  chat_workspace_link_id: Generated<string>;
  organisation_id: string;
  platform: 'slack' | 'teams';
  external_workspace_id: string;
  linked_by: string;
  linked_at: CreatedAt;
  /** U16: the bot app's keys sealed with the keyring (`SealedJson`), never returned by a route. */
  sealed_credentials: ColumnType<SealedJson | null, string | null | undefined, string | null>;
  display_name: string | null;
  status: Generated<'active' | 'failing'>;
}

export interface ChatIdentityLinksTable {
  chat_identity_link_id: Generated<string>;
  organisation_id: string;
  chat_workspace_link_id: string;
  external_user_id: string;
  email: string;
  refreshed_at: Timestamp;
  /** U16: what the platform needs to message this person directly (BR1.5). */
  dm_reference: ColumnType<Record<string, string> | null, string | null | undefined, string | null>;
}

export type PrivacyPreset = 'none' | 'gdpr' | 'uk-gdpr';
export type SensitiveContentPolicy = 'keep-raw-admin-only' | 'discard-raw-keep-excerpt';

export interface OrganisationSettingsTable {
  settings_id: Generated<string>;
  organisation_id: string;
  privacy_preset: Generated<PrivacyPreset>;
  security_classifications: ColumnType<string[], string[] | undefined, string[]>;
  sensitive_content_policy: Generated<SensitiveContentPolicy>;
  raw_content_retention_days: number | null;
  personal_data_requests: Generated<boolean>;
  default_review_period_days: Generated<number>;
  logo_ref: string | null;
  primary_colour: string | null;
  updated_by: string | null;
  updated_at: Timestamp;
}

export interface AdminActivityTable {
  entry_id: Generated<string>;
  organisation_id: string;
  actor_id: string;
  action: string;
  subject_ref: string;
  changed_fields: ColumnType<unknown, string | null, never> | null;
  occurred_at: CreatedAt;
}

export interface OrganisationStatusChangesTable {
  status_change_id: Generated<string>;
  organisation_id: string;
  operator_id: string;
  from_status: 'active' | 'suspended';
  to_status: 'active' | 'suspended';
  reason: string;
  changed_at: CreatedAt;
}

export interface SupportSessionsTable {
  support_session_id: Generated<string>;
  organisation_id: string;
  operator_id: string;
  reason: string;
  opened_at: CreatedAt;
  expires_at: Timestamp;
}

export interface SupportAccessEntriesTable {
  support_access_id: Generated<string>;
  organisation_id: string;
  support_session_id: string;
  operator_id: string;
  subject_ref: string;
  reason: string;
  opened_at: CreatedAt;
}

export interface RateLimitCountersTable {
  key: string;
  window_start: Timestamp;
  count: number;
}

/** U4 (entities.md ProviderCredential): a provider key sealed with AES-256-GCM, never returned. */
export interface AiProviderCredentialsTable {
  id: Generated<string>;
  organisation_id: string;
  key_version: number;
  nonce: Buffer;
  ciphertext: Buffer;
  auth_tag: Buffer;
  needs_reentry: Generated<boolean>;
  created_by: string;
  created_at: CreatedAt;
}

export type AiConnection = 'provider' | 'openai-compatible';
export type AiProvider = 'anthropic' | 'openai' | 'google' | 'mistral';
export type AiModelStatus = 'untested' | 'passing' | 'failing';

/** U4 (entities.md ModelConfig): one per organisation; the light tier's columns may be null. */
export interface AiModelConfigsTable {
  id: Generated<string>;
  organisation_id: string;
  main_connection: AiConnection;
  main_provider: AiProvider | null;
  main_endpoint: string | null;
  main_model: string;
  main_credential_id: string | null;
  light_connection: AiConnection | null;
  light_provider: AiProvider | null;
  light_endpoint: string | null;
  light_model: string | null;
  light_credential_id: string | null;
  status: Generated<AiModelStatus>;
  last_tested_at: Timestamp | null;
  last_test_result: ColumnType<unknown, string | null, string | null> | null;
  updated_by: string;
  updated_at: Timestamp;
  created_at: CreatedAt;
}

/** U5 (entities.md RiskSettings): one row per organisation; none means the defaults. */
export interface RiskSettingsTable {
  organisation_id: string;
  medium_affected_count: Generated<number>;
  high_affected_count: Generated<number>;
  medium_types: Generated<string[]>;
  high_contradiction_types: Generated<string[]>;
  updated_by: string | null;
  updated_at: Timestamp | null;
}

/** U7 entities.md: the kinds U7 serves (NFR design Q1); U8 adds its three (functional spec). */
export type NotificationKind =
  | 'item-stale'
  | 'item.unowned'
  | 'support-session-opened'
  | 'connection-failed'
  | 'connection-recovered'
  | 'upload-unreadable'
  // U9 BR2.3: content has waited more than a day to be read (migration 0026).
  | 'extraction-waiting'
  // U16 BR5.3: the platform refused the bot's keys (migration 0027).
  | 'chat-app-failing';

export interface NotificationsTable {
  notification_id: Generated<string>;
  organisation_id: string;
  recipient_id: string;
  kind: NotificationKind;
  subject_type: 'item' | 'support-session' | 'connection' | 'source-document' | 'chat-workspace';
  subject_id: string;
  created_at: CreatedAt;
  /** The UTC date of `created_at`, set by the database (NFR design Q2). */
  created_on: ColumnType<string, string | undefined, never>;
  read_at: Timestamp | null;
  run_date: ColumnType<string | null, string | null | undefined, string | null>;
  email_queued_at: Timestamp | null;
  more_waiting: number | null;
  /** U16 BR6.3: set once the bot has sent the direct message. */
  chat_delivered_at: Timestamp | null;
}

export interface NotificationPreferencesTable {
  organisation_id: string;
  user_id: string;
  kind: NotificationKind;
  email: Generated<boolean>;
  /** U16 BR6.1: the chat switch beside `email`. */
  chat: Generated<boolean>;
  updated_at: Timestamp;
}

export interface ReminderLogTable {
  organisation_id: string;
  item_id: string;
  run_date: string;
  reviewed_at: Timestamp;
  recipient_count: number;
  reminded_at: CreatedAt;
}

export interface FreshnessRunsTable {
  organisation_id: string;
  run_date: string;
  attempt: 'first' | 'cont-1' | 'cont-2' | 'cont-3';
  finished_at: Timestamp;
  complete: boolean;
}

export interface OperatorUserTable {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean | null;
}

export interface ApiKeyTable {
  id: string;
  configId: string;
  name: string | null;
  start: string | null;
  referenceId: string;
  prefix: string | null;
  key: string;
  enabled: boolean | null;
  rateLimitEnabled: boolean | null;
  requestCount: number | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface ServiceAccountsTable {
  service_account_id: Generated<string>;
  organisation_id: string;
  name: string;
  role: Generated<'Reader' | 'Contributor'>;
  status: Generated<'active' | 'deactivated'>;
  api_key_id: string;
  created_at: CreatedAt;
  purpose: Generated<'agent' | 'extraction'>;
  created_by: string | null;
}

export interface GroupsTable {
  group_id: Generated<string>;
  organisation_id: string;
  name: string;
  created_at: CreatedAt;
  role: Generated<Role>;
}

export interface GroupMembersTable {
  organisation_id: string;
  group_id: string;
  user_id: string;
}

export interface ItemsTable {
  item_id: Immutable<string>;
  organisation_id: Immutable<string>;
  /** The type key (U3 entities Item.typeKey); never changes after creation (BR1.1). */
  type: string;
  current_version_id: string;
  status: Generated<'active' | 'archived'>;
  last_reviewed_at: Timestamp | null;
  created_at: CreatedAt;
  last_reviewed_by: string | null;
}

export interface ItemVersionsTable {
  version_id: Immutable<string>;
  organisation_id: Immutable<string>;
  item_id: Immutable<string>;
  version_number: Immutable<number>;
  title: Immutable<string>;
  content: Immutable<string>;
  why: Immutable<string | null>;
  owners: ColumnType<OwnerRef[], string, never>;
  sources: ColumnType<Source[], string, never>;
  proposal_id: Immutable<string>;
  approved_by: Immutable<string>;
  approved_at: ColumnType<Date, Date | string, never>;
  flags: ColumnType<string[], string[] | undefined, never>;
  // U3 (filled from the proposal and settings when left out).
  type_version: ColumnType<number, number | undefined, never>;
  type_fields: ColumnType<Record<string, unknown>, string | undefined, never>;
  applies_to: ColumnType<AppliesTo | null, string | null | undefined, never>;
  review_period_days: ColumnType<number, number | undefined, never>;
  status: ColumnType<'active' | 'archived', 'active' | 'archived' | undefined, never>;
  approval_rule: ColumnType<ApprovalRule | null, ApprovalRule | null | undefined, never>;
  valid_until: ColumnType<string | null, string | null | undefined, never>;
  still_relevant_while: ColumnType<string | null, string | null | undefined, never>;
  proposed_by: ColumnType<string, string | undefined, never>;
  reason: ColumnType<string, string | undefined, never>;
}

export interface LinksTable {
  link_id: Generated<string>;
  organisation_id: string;
  from_item_id: string;
  to_item_id: string;
  link_type: string;
  added_in_version_id: string;
  removed_in_version_id: string | null;
  added_at: Timestamp;
  removed_at: Timestamp | null;
}

export interface ItemTypesTable {
  organisation_id: string;
  type_key: string;
  version: number;
  name: string;
  built_in: boolean;
  fields: ColumnType<TypeField[], string | undefined, never>;
  status: Generated<'active' | 'retired'>;
  proposal_id: string | null;
  approved_by: string | null;
  approved_at: Timestamp | null;
}

export interface LinkTypesTable {
  organisation_id: string;
  link_type_key: string;
  version: number;
  name: string;
  built_in: boolean;
  status: Generated<'active' | 'retired'>;
  proposal_id: string | null;
  approved_by: string | null;
  approved_at: Timestamp | null;
}

export interface OwnershipChangesTable {
  ownership_change_id: Generated<string>;
  organisation_id: string;
  item_id: string;
  removed_owner: string;
  reason: 'owner-deactivated';
  became_unowned: boolean;
  occurred_at: CreatedAt;
}

export interface ReviewConfirmationsTable {
  confirmation_id: Generated<string>;
  organisation_id: string;
  item_id: string;
  version_id: string;
  confirmed_by: string;
  confirmed_at: CreatedAt;
}

export interface ItemSearchTable {
  organisation_id: string;
  item_id: string;
  document: string;
}

export interface ProposalsTable {
  proposal_id: Generated<string>;
  organisation_id: string;
  kind: string;
  item_id: string;
  base_version_id: string | null;
  changes: Json<ProposalChanges>;
  reason: string;
  origin: string;
  proposer_kind: string;
  proposer_id: string;
  status: Generated<ProposalStatus>;
  created_at: CreatedAt;
  idempotency_key: string;
  request_hash: string;
  // U6 (migration 0023).
  revision: Generated<number>;
  assessment: ColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
  assessment_revision: number | null;
  updated_at: Generated<Date>;
  // U9 ExtractionMark (migration 0026).
  unsure: Generated<boolean>;
  re_raised_from: string | null;
}

export type OwnerKind = 'user' | 'group' | 'context' | 'pool';

/** U6 entities.md ApprovalParty: one owner entry that must approve a revision. */
export interface ApprovalPartiesTable {
  party_id: Generated<string>;
  organisation_id: string;
  proposal_id: string;
  revision: number;
  item_id: string;
  owner_kind: OwnerKind;
  owner_ref: string | null;
  satisfied_by_approval_id: string | null;
}

export interface ApprovalsTable {
  approval_id: Generated<string>;
  organisation_id: string;
  proposal_id: string;
  revision: number;
  approver_id: string;
  on_behalf_of: ColumnType<unknown[] | null, string | null | undefined, never>;
  is_self_approval: Generated<boolean>;
  is_override: Generated<boolean>;
  override_reason: string | null;
  comment: string | null;
  satisfied: ColumnType<unknown[], string | undefined, never>;
  approved_at: CreatedAt;
}

export interface ChangeRequestsTable {
  change_request_id: Generated<string>;
  organisation_id: string;
  proposal_id: string;
  revision: number;
  requested_by: string;
  reason: string;
  requested_at: CreatedAt;
}

export interface SupportsTable {
  support_id: Generated<string>;
  organisation_id: string;
  proposal_id: string;
  user_id: string;
  role_at_support: 'reader' | 'contributor' | 'approver' | 'admin';
  team_id: string | null;
  comment: string | null;
  supported_at: CreatedAt;
}

export interface ReassessmentLinksTable {
  reassessment_id: Generated<string>;
  organisation_id: string;
  original_proposal_id: string;
  context_item_id: string;
  reassess_proposal_id: string;
  created_at: CreatedAt;
}

export interface DraftsTable {
  draft_id: Generated<string>;
  organisation_id: string;
  user_id: string;
  kind: 'create' | 'change' | 'add-link' | 'remove-link';
  item_id: string | null;
  changes: Json<ProposalChanges>;
  reason: string | null;
  created_at: CreatedAt;
  updated_at: Timestamp;
  /** U19 (CC13): the proposal this draft revises, when it does. */
  proposal_id: ColumnType<string | null, string | null | undefined, string | null>;
}

export interface GapRequestsTable {
  gap_request_id: Generated<string>;
  organisation_id: string;
  raised_by: string;
  question: string;
  nearest_context_id: string | null;
  status: Generated<'open' | 'accepted' | 'dismissed'>;
  draft_id: string | null;
  resolution_reason: string | null;
  resolved_by: string | null;
  resolved_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  idempotency_key: string;
  created_at: CreatedAt;
}

export interface SupportSettingsTable {
  organisation_id: string;
  supporter_count: Generated<number>;
  active_people_percent: Generated<number>;
  updated_by: string | null;
  updated_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
}

/** What a proposal asks for (entities `Proposal.changes`). */
export interface ProposalChanges {
  title?: string;
  type?: string;
  content?: string;
  why?: string | null;
  owners?: OwnerRef[];
  // U9 BR6.2: an extracted proposal's source carries its excerpt (at most 1,000 characters).
  sources?: { title: string; url?: string; excerpt?: string }[];
  addLinks?: { toItemId: string; linkType: string }[];
  removeLinks?: { toItemId: string; linkType: string }[];
  // U3: type fields (BR1.2), applies-to (BR8.5), review period (BR7.1), archive (BR4.1), and a
  // context's approval rule and temporary-context fields (BR6.2, BR6.6).
  typeFields?: Record<string, unknown>;
  appliesTo?: AppliesTo | null;
  reviewPeriodDays?: number;
  status?: 'archived';
  approvalRule?: ApprovalRule | null;
  validUntil?: string | null;
  stillRelevantWhile?: string | null;
}

export interface DecisionsTable {
  decision_id: Generated<string>;
  organisation_id: string;
  proposal_id: string;
  decider_id: string;
  outcome: 'approved' | 'rejected' | 'withdrawn';
  comment: string | null;
  is_self_approval: boolean;
  decided_at: CreatedAt;
  // U6 (migration 0023): in what capacity the decider acted, and an Admin override.
  capacity?: 'owner' | 'context-owner' | 'approver' | 'admin' | null;
  is_override?: boolean;
  on_behalf_of?: ColumnType<unknown[] | null, string | null | undefined, never>;
}

// ---------- U8 ingestion (entities.md; migration 0018) ----------

export type PushMode = 'none' | 'webhook' | 'listen';
export type ConnectionState = 'active' | 'disabled' | 'removed';
export type ConnectionHealth = 'waiting-first-sync' | 'ok' | 'retrying' | 'failed';
export type FailureKind = 'access' | 'passing' | 'connector-unavailable';
export type SyncTrigger =
  // U13 BR6.4 (migration 0021): `export`, the run an export import commits through.
  'scheduled' | 'push' | 'sync-now' | 'first-run' | 'continuation' | 'export';
export type SourceDocumentKind = 'document' | 'message' | 'transcript' | 'export';
export type SourceDocumentStatus = 'processing' | 'active' | 'unreadable' | 'deleted-at-source';
export type UnreadableReason =
  'empty' | 'no-text' | 'password-protected' | 'damaged' | 'too-much-text' | 'unsupported-type';

/** A sealed secret as stored in jsonb: `sealKey`'s parts, base64 (security design). */
import type { SealedJson } from './ai-key-seal.ts';
export type { SealedJson };

export interface ScopeSelection {
  scopeId: string;
  kind: 'folder' | 'channel' | 'meeting' | 'project';
  label: string;
}
export interface CredentialFieldSpec {
  name: string;
  label: string;
  secret: boolean;
}
export interface ExcerptEntry {
  start: number;
  end: number;
  hash: string;
}

export interface ConnectorKindsTable {
  kind_id: string;
  display_name: string;
  contract_version: number;
  status: 'available' | 'refused';
  refused_reason: string | null;
  scope_kinds: string[];
  credential_fields: Json<CredentialFieldSpec[]>;
  push_mode: PushMode;
  built_in: Generated<boolean>;
  registered_at: Generated<Date>;
}

export interface ConnectorKindBreakersTable {
  kind_id: string;
  open_until: Timestamp;
}

export interface ConnectionsTable {
  connection_id: Generated<string>;
  organisation_id: string;
  kind_id: string;
  display_name: string;
  external_account_id: string | null;
  sealed_credentials: ColumnType<SealedJson | null, string | null | undefined, string | null>;
  scopes: ColumnType<ScopeSelection[], string | undefined, string>;
  state: Generated<ConnectionState>;
  health: Generated<ConnectionHealth>;
  failure_kind: FailureKind | null;
  last_error_code: string | null;
  last_error_message: string | null;
  consecutive_failures: Generated<number>;
  failed_since: Timestamp | null;
  last_sync_at: Timestamp | null;
  last_attempt_at: Timestamp | null;
  next_check_at: Timestamp | null;
  cursor: string | null;
  push_active: Generated<boolean>;
  sync_pending: Generated<boolean>;
  sync_trigger: SyncTrigger | null;
  sync_running_until: Timestamp | null;
  push_setup_pending: Generated<boolean>;
  push_setup_requested_at: Timestamp | null;
  created_by: string | null;
  created_at: CreatedAt;
  removed_at: Timestamp | null;
}

export interface PushSubscriptionsTable {
  connection_id: string;
  organisation_id: string;
  /** Null while a first subscribe is pending (U11 NFR5.24). */
  token_hash: string | null;
  /** U11 NFR5.24: the token of a subscribe in progress; matches for 10 minutes. */
  pending_token_hash: string | null;
  pending_since: Timestamp | null;
  provider_subscription_id: string | null;
  sealed_secret: ColumnType<SealedJson | null, string | null | undefined, string | null>;
  expires_at: Timestamp | null;
  last_push_at: Timestamp | null;
  listener_until: Timestamp | null;
}

/** U12 BR5.7: a change a push carried, waiting for the next sync run (ids only). */
export interface PushPendingChangesTable {
  organisation_id: string;
  connection_id: string;
  external_id: string;
  change_type: 'upsert' | 'delete';
  scope_id: string | null;
  received_at: Timestamp;
}

export interface SourceDocumentsTable {
  source_document_id: Generated<string>;
  organisation_id: string;
  connection_id: string;
  external_id: string;
  scope_id: string | null;
  kind: SourceDocumentKind;
  title: string;
  url: string | null;
  author: string | null;
  source_timestamp: Timestamp;
  status: Generated<SourceDocumentStatus>;
  unreadable_reason: UnreadableReason | null;
  deleted_at_source_at: Timestamp | null;
  current_version: number | null;
  current_content_hash: string | null;
  media_type: string | null;
  byte_size: ColumnType<string | null, number | null | undefined, number | null>;
  uploaded_by: string | null;
  upload_object_ref: string | null;
  first_seen_at: Generated<Date>;
  last_seen_at: Timestamp;
}

export interface SourceDocumentVersionsTable {
  source_document_id: string;
  organisation_id: string;
  version_number: number;
  content_hash: string;
  text_ref: string | null;
  text_expires_at: Timestamp | null;
  raw_content_ref: string | null;
  excerpt_index: Json<ExcerptEntry[]>;
  text_length: number;
  changed_at: Timestamp;
  stored_at: Generated<Date>;
  released_at: Timestamp | null;
}

export interface SyncRunsTable {
  sync_run_id: Generated<string>;
  organisation_id: string;
  connection_id: string;
  trigger: SyncTrigger;
  started_at: Generated<Date>;
  finished_at: Timestamp | null;
  outcome: 'ok' | 'partial' | 'failed' | null;
  documents_seen: Generated<number>;
  documents_changed: Generated<number>;
  documents_skipped: Generated<number>;
  error_code: string | null;
}

// ---------- U13 export imports (entities ExportImport; migration 0021) ----------

export type ExportImportStatus =
  'scanning' | 'choosing' | 'importing' | 'done' | 'refused' | 'failed';
export interface ExportProject {
  scopeId: string;
  label: string;
  conversations: number;
}
export interface ExportCounts {
  conversations: number;
  imported: number;
  unchanged: number;
  skipped: number;
  outsideProjects: number;
}
export interface ExportProblem {
  conversationId?: string;
  title?: string;
  reason: string;
}
/** At most 1,000 problems are kept; `more` counts the rest (BR5.3). */
export interface ExportProblems {
  items: ExportProblem[];
  more: number;
}

export interface ExportImportsTable {
  id: string;
  organisation_id: string;
  connection_id: string;
  uploaded_by: string;
  object_key: string | null;
  size_bytes: ColumnType<string, number, number>;
  status: Generated<ExportImportStatus>;
  projects_found: Json<ExportProject[]> | null;
  projects_chosen: Json<string[]> | null;
  counts: Json<ExportCounts> | null;
  problems: Json<ExportProblems> | null;
  sync_run_id: string | null;
  refused_reason: string | null;
  created_at: Generated<Date>;
  finished_at: Timestamp | null;
  updated_at: Generated<Date>;
}

/**
 * U17 (entities.md SandboxSession): one person's hypothetical change with U5's assessment.
 * `changes` and `assessment` are stored as the service produced them and read back as JSON.
 */
export interface SandboxSessionsTable {
  sandbox_id: string;
  organisation_id: string;
  user_id: string;
  actor_role: 'contributor' | 'approver' | 'admin';
  changes: Json<unknown[]>;
  assessment: Json<Record<string, unknown>>;
  created_at: Generated<Date>;
  last_used_at: Timestamp;
  expires_at: Timestamp;
}

/** U17 (entities.md ScenarioRun): one AI walkthrough, removed with its sandbox. */
export interface ScenarioRunsTable {
  scenario_run_id: Generated<string>;
  sandbox_id: string;
  organisation_id: string;
  process_item_id: string;
  prompt: string;
  status: 'complete' | 'unavailable';
  walkthrough: string | null;
  citations: Json<unknown[]>;
  citations_dropped: Generated<number>;
  ran_at: Generated<Date>;
}

// ---------- U14 knowledge query (entities.md; migration 0024) ----------

type NullableJson<T> = ColumnType<T | null, string | null | undefined, string | null>;

/** U14 (entities.md Conversation): one person's Ask thread on the web. */
export interface ConversationsTable {
  conversation_id: Generated<string>;
  organisation_id: string;
  user_id: string;
  title: string | null;
  created_at: Timestamp;
  last_message_at: Timestamp;
}

/** U14 (entities.md ConversationMessage): one turn, by the person or the engine. */
export interface ConversationMessagesTable {
  message_id: Generated<string>;
  conversation_id: string;
  organisation_id: string;
  position: number;
  author: 'person' | 'engine';
  kind:
    | 'question'
    | 'change-description'
    | 'answer'
    | 'no-match'
    | 'unavailable'
    | 'impact'
    | 'draft-ready'
    | 'not-allowed'
    | 'draft-declined';
  text: string;
  citations: NullableJson<unknown[]>;
  citations_dropped: number | null;
  results: NullableJson<unknown[]>;
  gap_offer: NullableJson<{ question: string }>;
  proposed_change: NullableJson<Record<string, unknown>>;
  assessment: NullableJson<Record<string, unknown>>;
  draft_id: string | null;
  responds_to: string | null;
  created_at: Timestamp;
}

/** U14 (entities.md AskSettings): retention days, 1 to 90, default 7. */
export interface AskSettingsTable {
  organisation_id: string;
  conversation_retention_days: Generated<number>;
  updated_by: string | null;
  updated_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
}

/** U14 (entities.md LifeSummary): the stored AI summary, reused while its mark matches. */
export interface LifeSummariesTable {
  organisation_id: string;
  item_id: string;
  history_mark: string;
  overview: string;
  entries: Json<unknown[]>;
  generated_at: Timestamp;
}

/** U19 (CC7): an uploaded organisation logo; PNG, WebP or cleaned SVG, at most 512 KB. */
export interface OrganisationLogosTable {
  logo_id: Generated<string>;
  organisation_id: string;
  object_key: string;
  content_type: 'image/png' | 'image/webp' | 'image/svg+xml';
  size_bytes: number;
  created_at: CreatedAt;
}

export interface Database {
  organisations: OrganisationsTable;
  user: UserTable;
  apikey: ApiKeyTable;
  service_accounts: ServiceAccountsTable;
  groups: GroupsTable;
  group_members: GroupMembersTable;
  items: ItemsTable;
  item_versions: ItemVersionsTable;
  links: LinksTable;
  proposals: ProposalsTable;
  decisions: DecisionsTable;
  session: SessionTable;
  account: AccountTable;
  verification: VerificationTable;
  invitations: InvitationsTable;
  chat_workspace_links: ChatWorkspaceLinksTable;
  chat_identity_links: ChatIdentityLinksTable;
  organisation_settings: OrganisationSettingsTable;
  admin_activity: AdminActivityTable;
  organisation_status_changes: OrganisationStatusChangesTable;
  support_sessions: SupportSessionsTable;
  support_access_entries: SupportAccessEntriesTable;
  rate_limit_counters: RateLimitCountersTable;
  operator_user: OperatorUserTable;
  item_types: ItemTypesTable;
  link_types: LinkTypesTable;
  ownership_changes: OwnershipChangesTable;
  review_confirmations: ReviewConfirmationsTable;
  item_search: ItemSearchTable;
  ai_model_configs: AiModelConfigsTable;
  ai_provider_credentials: AiProviderCredentialsTable;
  risk_settings: RiskSettingsTable;
  notifications: NotificationsTable;
  notification_preferences: NotificationPreferencesTable;
  reminder_log: ReminderLogTable;
  freshness_runs: FreshnessRunsTable;
  connector_kinds: ConnectorKindsTable;
  connector_kind_breakers: ConnectorKindBreakersTable;
  connections: ConnectionsTable;
  push_subscriptions: PushSubscriptionsTable;
  push_pending_changes: PushPendingChangesTable;
  source_documents: SourceDocumentsTable;
  source_document_versions: SourceDocumentVersionsTable;
  sync_runs: SyncRunsTable;
  export_imports: ExportImportsTable;
  sandbox_sessions: SandboxSessionsTable;
  scenario_runs: ScenarioRunsTable;
  approval_parties: ApprovalPartiesTable;
  approvals: ApprovalsTable;
  change_requests: ChangeRequestsTable;
  supports: SupportsTable;
  reassessment_links: ReassessmentLinksTable;
  drafts: DraftsTable;
  gap_requests: GapRequestsTable;
  support_settings: SupportSettingsTable;
  conversations: ConversationsTable;
  conversation_messages: ConversationMessagesTable;
  ask_settings: AskSettingsTable;
  life_summaries: LifeSummariesTable;
  organisation_logos: OrganisationLogosTable;
  extraction_documents: ExtractionDocumentsTable;
  extraction_runs: ExtractionRunsTable;
  read_passages: ReadPassagesTable;
  extraction_statements: ExtractionStatementsTable;
  sightings: SightingsTable;
  item_strength: ItemStrengthTable;
  extraction_usage: ExtractionUsageTable;
  extraction_settings: ExtractionSettingsTable;
}

// ---------- U9 extraction (entities.md; migration 0026) ----------

export type ExtractionRunStatus = 'waiting' | 'reading' | 'done' | 'gone' | 'failed' | 'superseded';
export type ExtractionQueue = 'changed' | 'backfill';
export type ExtractionTrigger = SyncTrigger | 'upload';
export type DeferReason =
  | 'not-configured'
  | 'timeout'
  | 'connection'
  | 'rate-limited'
  | 'provider-error'
  | 'busy'
  | 'cap'
  | 'lease';
export type StatementConfidence = 'high' | 'medium' | 'low';
export type StatementMatch = 'already-says' | 'changes-item' | 'new-item';
export type StatementOutcome =
  | 'proposed'
  | 'sighted-item'
  | 'sighted-open-proposal'
  | 'sighted-rejected-proposal'
  | 're-raised'
  | 'dropped-low-confidence'
  | 'failed';

export interface ExtractionDocumentsTable {
  organisation_id: string;
  source_document_id: string;
  newest_content_hash: string;
  newest_changed_at: Date;
  locked_by_run_id: string | null;
  locked_until: Date | null;
}

export interface ExtractionRunsTable {
  run_id: Generated<string>;
  organisation_id: string;
  source_document_id: string;
  content_hash: string;
  status: Generated<ExtractionRunStatus>;
  queue: ExtractionQueue;
  trigger: ExtractionTrigger | null;
  changed_at: Date;
  waiting_since: Date;
  queued_at: Date;
  last_defer_reason: DeferReason | null;
  ever_deferred: Generated<boolean>;
  attempts: Generated<number>;
  batches_done: Generated<number>;
  passages_read: Generated<number>;
  statements_found: Generated<number>;
  reserved_batch: number | null;
  reserved_size: number | null;
  heartbeat_at: Date | null;
  resume_count: Generated<number>;
  finished_at: Date | null;
  created_at: CreatedAt;
}

export interface ReadPassagesTable {
  organisation_id: string;
  source_document_id: string;
  passage_hash: string;
  first_read_at: Generated<Date>;
}

export interface ExtractionStatementsTable {
  statement_id: Generated<string>;
  organisation_id: string;
  run_id: string;
  fingerprint: string;
  confidence: StatementConfidence;
  match: StatementMatch | null;
  target_item_id: string | null;
  outcome: StatementOutcome;
  proposal_id: string | null;
  excerpt: string | null;
  passage_start: number;
  passage_end: number;
}

export interface SightingsTable {
  sighting_id: Generated<string>;
  organisation_id: string;
  subject_kind: 'item' | 'proposal';
  subject_id: string;
  source_document_id: string;
  statement_id: string | null;
  excerpt: string | null;
  seen_at: Generated<Date>;
  after_rejection: Generated<boolean>;
}

export interface ItemStrengthTable {
  organisation_id: string;
  item_id: string;
  places_seen: Generated<number>;
}

export interface ExtractionUsageTable {
  organisation_id: string;
  day: ColumnType<string, string, string>;
  used: Generated<number>;
}

export interface ExtractionSettingsTable {
  organisation_id: string;
  daily_passage_cap: Generated<number>;
  updated_by: string | null;
  updated_at: Date | null;
}
