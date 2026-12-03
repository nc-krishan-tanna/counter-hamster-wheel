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
}

export async function notificationEmail(
  trx: OrgTransaction,
  notificationId: string,
  site: { origin: string },
): Promise<NotificationEmail | null> {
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
  if (preferences.find((p) => p.kind === n.kind)?.email === false) return null;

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
