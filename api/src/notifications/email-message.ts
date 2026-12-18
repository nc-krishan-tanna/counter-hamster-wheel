/**
 * The email of one notification, read at send time (W2 step 4; BR2.3, BR2.4; NFR6.2). Null when
 * nothing should be sent: the notification is gone, its recipient is no longer an active person,
 * they switched email off for the kind since, or the subject is gone. The text holds the subject's
 * title and a link (built like U2's emails), never item content or operator detail.
 */
import type { OrgTransaction } from '../db/with-organisation.ts';
import { KnowledgeGraphReader } from '../knowledge-graph/index.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';
import { getNotification, getPreferences } from './repo.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface NotificationEmail {
  to: string;
  subject: string;
  text: string;
  /** The link the text ends with; U16's chat message sends the subject and this. */
  url: string;
}

/**
 * `channel` picks which switch the recipient may have turned off: `email` (default) or, for
 * U16's direct message, `chat`. The words are the same for both (BR6.3).
 */
export async function notificationEmail(
  trx: OrgTransaction,
  notificationId: string,
  site: { origin: string },
  channel: 'email' | 'chat' = 'email',
): Promise<NotificationEmail | null> {
  const message = await compose(trx, notificationId, site, channel);
  // Every text carries exactly one link of the site, built from `site.origin`.
  return message
    ? { ...message, url: /https?:\/\/\S+/.exec(message.text)?.[0] ?? site.origin }
    : null;
}

async function compose(
  trx: OrgTransaction,
  notificationId: string,
  site: { origin: string },
  channel: 'email' | 'chat',
): Promise<Omit<NotificationEmail, 'url'> | null> {
  if (!UUID.test(notificationId)) return null;
  const n = await getNotification(trx, notificationId);
  if (!n) return null;
  const person = await trx
    .selectFrom('user')
    .select('email')
    .where('id', '=', n.recipientId)
    .where('organisation_id', '=', currentOrganisation())
    .where('status', '=', 'active')
    .executeTakeFirst();
  if (!person) return null;
  const preferences = await getPreferences(trx, n.recipientId);
  if (preferences.find((p) => p.kind === n.kind)?.[channel] === false) return null;

  if (n.subjectType === 'support-session') {
    const session = await trx
      .selectFrom('support_sessions')
      .select('expires_at')
      .where('support_session_id', '=', n.subjectId)
      .executeTakeFirst();
    if (!session) return null;
    const until = session.expires_at.toISOString().slice(0, 16).replace('T', ' ');
    return {
      to: person.email,
      subject: 'A support session was opened for your organisation',
      text: `The service operator opened a support session for your organisation. It ends at ${until} UTC.\nSee the support access log: ${site.origin}/#/settings/support-access`,
    };
  }

  // U16 BR5.3: the chat app whose keys the platform refused (its name is read now).
  if (n.subjectType === 'chat-workspace') {
    const w = await trx
      .selectFrom('chat_workspace_links')
      .select(['platform', 'display_name'])
      .where('chat_workspace_link_id', '=', n.subjectId)
      .executeTakeFirst();
    if (!w) return null;
    const name = w.platform === 'slack' ? 'Slack' : 'Microsoft Teams';
    return {
      to: person.email,
      subject: `${name} refused the bot's keys`,
      text: `${name} refused the keys of "${w.display_name ?? name}". Paste new ones in Settings.\nSee your chat apps: ${site.origin}/#/settings/chat-apps`,
    };
  }

  // U8: the connection's name or the document's title, read now (never stored in the notice).
  if (n.subjectType === 'connection') {
    const c = await trx
      .selectFrom('connections')
      .select('display_name')
      .where('connection_id', '=', n.subjectId)
      .where('state', '<>', 'removed')
      .executeTakeFirst();
    if (!c) return null;
    const link = `${site.origin}/#/settings/connections`;
    return n.kind === 'connection-recovered'
      ? {
          to: person.email,
          subject: `The connection "${c.display_name}" is working again`,
          text: `"${c.display_name}" synced successfully again.\nSee your connections: ${link}`,
        }
      : {
          to: person.email,
          subject: `The connection "${c.display_name}" has stopped syncing`,
          text: `"${c.display_name}" has stopped syncing. Check its credentials and try again.\nSee your connections: ${link}`,
        };
  }
  if (n.subjectType === 'source-document') {
    const d = await trx
      .selectFrom('source_documents')
      .select(['title', 'unreadable_reason'])
      .where('source_document_id', '=', n.subjectId)
      .executeTakeFirst();
    if (!d) return null;
    return {
      to: person.email,
      subject: `"${d.title}" could not be read`,
      text: `The file you uploaded, "${d.title}", could not be read (${d.unreadable_reason ?? 'unreadable'}).\nSee its status: ${site.origin}/#/uploads/${n.subjectId}`,
    };
  }

  const [item] = await KnowledgeGraphReader.getItems(trx, [n.subjectId]);
  if (!item || item.status !== 'active') return null;
  const link = `${site.origin}/#/items/${n.subjectId}`;
  if (n.kind === 'item.unowned')
    return {
      to: person.email,
      subject: `"${item.title}" has no owner`,
      text: `"${item.title}" has no active owner any more. Name a new owner: ${link}`,
    };
  const more = n.moreWaiting ? `\nand ${n.moreWaiting} more in your inbox` : '';
  return {
    to: person.email,
    subject: `"${item.title}" needs review`,
    text: `"${item.title}" needs review: its review period has run out.\nOpen it: ${link}${more}`,
  };
}
