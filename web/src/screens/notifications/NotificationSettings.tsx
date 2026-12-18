/**
 * S11 notification settings (WF6): kinds against channels. The web app is always on; email is
 * and chat are switched per kind (`/notification-preferences`, U7; chat U16 BR6.4); the chat
 * switches work only where chat is switched on for the install.
 */
import { useState } from 'react';
import { ErrorText, LiveStatus } from '../../components/ui/field.tsx';
import { api } from '../../lib/api.ts';
import { useResource } from '../../lib/use-resource.ts';
import { problemMessage } from '../../problem-message.ts';

const LABELS: Record<string, string> = {
  'item-stale': 'An item needs review',
  'item.unowned': 'An item has no owner',
  'support-session-opened': 'Support opened the organisation',
  'connection-failed': 'A connection failed',
  'connection-recovered': 'A connection recovered',
  'upload-unreadable': 'An upload could not be read',
  'extraction-waiting': 'Content is waiting to be read',
  'chat-app-failing': 'A chat app needs new keys',
};

interface Preference {
  kind: string;
  email: boolean;
  chat?: boolean;
}
interface Preferences {
  preferences: Preference[];
  /** U16: chat is switched on for this install. */
  chatAvailable?: boolean;
}

export function NotificationSettings() {
  const prefs = useResource<Preferences>('/notification-preferences');
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState('');

  const toggle = async (p: Preference, channel: 'email' | 'chat') => {
    const before = prefs.data;
    if (!before) return;
    const next = !(p[channel] ?? true);
    setStatus('');
    setFailure('');
    // Show the change at once; put it back if the save is refused.
    prefs.set({
      ...before,
      preferences: before.preferences.map((x) =>
        x.kind === p.kind ? { ...x, [channel]: next } : x,
      ),
    });
    try {
      const { data } = await api.put<Preferences>('/notification-preferences', {
        preferences: [{ kind: p.kind, [channel]: next }],
      });
      prefs.set({ ...before, ...data });
      setStatus('Saved.');
    } catch (e) {
      prefs.set(before);
      setFailure(problemMessage(e));
    }
  };

  return (
    <section aria-labelledby="notifications-heading">
      <h1 id="notifications-heading" className="mb-4 text-2xl font-semibold">
        Notifications
      </h1>
      {prefs.error && !prefs.data ? <ErrorText>{problemMessage(prefs.error)}</ErrorText> : null}
      {prefs.data ? (
        <table className="w-full text-left">
          <thead>
            <tr>
              <th scope="col">Notification</th>
              <th scope="col">Web app</th>
              <th scope="col">Email</th>
              <th scope="col">Chat</th>
            </tr>
          </thead>
          <tbody>
            {prefs.data.preferences.map((p) => {
              const label = LABELS[p.kind] ?? p.kind;
              return (
                <tr key={p.kind} aria-label={label}>
                  <th scope="row">{label}</th>
                  <td>
                    <input
                      type="checkbox"
                      checked
                      disabled
                      aria-label={`Web app: ${label} (always on)`}
                    />
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      checked={p.email}
                      aria-label={`Email: ${label}`}
                      onChange={() => void toggle(p, 'email')}
                    />
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      checked={p.chat ?? true}
                      disabled={!prefs.data?.chatAvailable}
                      aria-label={`Chat: ${label}`}
                      onChange={() => void toggle(p, 'chat')}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : prefs.loading ? (
        <p>Loading…</p>
      ) : null}
      <p className="mt-3 text-sm">Chat notifications follow your chat app&apos;s settings.</p>
      {prefs.data && !prefs.data.chatAvailable ? (
        <p className="mt-1 text-sm">Chat is not switched on for this install.</p>
      ) : null}
      <LiveStatus message={status} />
      <ErrorText>{failure}</ErrorText>
    </section>
  );
}
