/**
 * S11 notification settings (WF6): kinds against channels. The web app is always on; email is
 * switched per kind (`/notification-preferences`, U7); chat follows the chat app's own settings
 * until an API offers chat preferences (functional spec, Assumptions).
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
};

interface Preference {
  kind: string;
  email: boolean;
}

export function NotificationSettings() {
  const prefs = useResource<{ preferences: Preference[] }>('/notification-preferences');
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState('');

  const toggle = async (p: Preference) => {
    const list = prefs.data?.preferences ?? [];
    setStatus('');
    setFailure('');
    // Show the change at once; put it back if the save is refused.
    prefs.set({
      preferences: list.map((x) => (x.kind === p.kind ? { ...x, email: !p.email } : x)),
    });
    try {
      const { data } = await api.put<{ preferences: Preference[] }>('/notification-preferences', {
        preferences: [{ kind: p.kind, email: !p.email }],
      });
      prefs.set(data);
      setStatus('Saved.');
    } catch (e) {
      prefs.set({ preferences: list });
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
                      onChange={() => void toggle(p)}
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
      <LiveStatus message={status} />
      <ErrorText>{failure}</ErrorText>
    </section>
  );
}
