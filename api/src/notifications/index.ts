/**
 * Notifications (U7; contract C7 `Notify`): the web inbox, email preferences and the
 * `notification` email kind. Other modules import only from this file (C7 lint rule).
 */
export type { Notify } from '../deps.ts';
export { createNotify, enqueueDelivery } from './notify.ts';
// U16 BR6.2: the freshness reminder step publishes chat deliveries beside its emails.
export { wantsChat } from './repo.ts';
export { notificationEmail, type NotificationEmail } from './email-message.ts';
export { createInbox, type Inbox, type Preference } from './inbox.ts';
export { registerNotificationRoutes } from './routes.ts';
