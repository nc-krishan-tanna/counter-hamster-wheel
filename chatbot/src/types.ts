export type Platform = 'slack' | 'teams';

/** What the platform needs to message a person directly (entities.md): Slack `{ channelId }`,
 * Teams `{ serviceUrl, conversationId }`. */
export type DmReference = Record<string, string>;

/** One linked workspace or tenant with its bot keys (BR5.2: only ever held in memory). */
export interface Link {
  chatWorkspaceId: string;
  /** Slack team id, or the Microsoft 365 tenant id. */
  externalWorkspaceId: string;
  credentials: Record<string, string>;
}

/** What the api's by-address lookup answers (functional spec, C1 internal). */
export interface OrganisationKeys {
  organisationId: string;
  status: string;
  links: Link[];
}

/** The fixed set of reasons an inbound request is refused (metrics label, NFR13.2). */
export type RefusalReason =
  | 'signature'
  | 'timestamp'
  | 'workspace'
  | 'body'
  | 'unknown-address'
  | 'limit'
  | 'token'
  | 'service-url';
