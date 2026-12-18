/**
 * U16 Settings → Chat apps (BR5.1, BR5.3, BR5.4; WF6): Admins connect their own Slack or Teams app
 * by pasting its keys, copy the events addresses, download the Slack app description, replace keys
 * and remove an app. Keys are write-only: they live in form state until the request is sent and
 * are never shown again or kept in browser storage (NFR5.10).
 */
import { useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button.tsx';
import { ConfirmDialog, Dialog } from '../../components/ui/dialog.tsx';
import { ErrorText, Field, Input, LiveStatus } from '../../components/ui/field.tsx';
import { api, ApiProblem } from '../../lib/api.ts';
import { useResource } from '../../lib/use-resource.ts';
import { problemMessage } from '../../problem-message.ts';
import { useBusy } from './forms.tsx';

interface ChatWorkspace {
  chatWorkspaceLinkId: string;
  platform: 'slack' | 'teams';
  displayName: string;
  status: 'active' | 'failing';
  credentialFieldsSet: string[];
}

type Keys = Record<string, string>;
type Platform = ChatWorkspace['platform'];

const PLATFORM_NAME: Record<Platform, string> = { slack: 'Slack', teams: 'Teams' };
const FIELDS: Record<Platform, [key: string, label: string][]> = {
  slack: [
    ['botToken', 'bot token'],
    ['signingSecret', 'signing secret'],
  ],
  teams: [
    ['appId', 'app id'],
    ['appPassword', 'app password'],
    ['tenantId', 'tenant id'],
    ['displayName', 'display name'],
  ],
};
// The display name is a label, not a key; it is optional (default "Microsoft Teams").
const OPTIONAL = new Set(['displayName']);
const KEY_NAMES: Record<string, string> = {
  botToken: 'Bot token',
  signingSecret: 'signing secret',
  appId: 'app id',
  appPassword: 'app password',
  tenantId: 'tenant id',
};

const fieldErrors = (e: unknown) =>
  e instanceof ApiProblem
    ? Object.fromEntries(e.errors.map((f) => [f.field.replace(/^credentials\./, ''), f.message]))
    : {};

const slackManifest = (origin: string) =>
  JSON.stringify(
    {
      display_information: { name: 'Context Engine' },
      features: { bot_user: { display_name: 'Context Engine', always_online: true } },
      oauth_config: {
        scopes: {
          bot: [
            'app_mentions:read',
            'chat:write',
            'im:history',
            'im:write',
            'users:read',
            'users:read.email',
          ],
        },
      },
      settings: {
        event_subscriptions: {
          request_url: `${origin}/chat/slack/events`,
          bot_events: ['app_mention', 'message.im'],
        },
        interactivity: { is_enabled: true, request_url: `${origin}/chat/slack/interactions` },
      },
    },
    null,
    2,
  );

/** The fields of one platform; `partial` (replace keys) leaves any of them empty. */
function KeyFields({
  platform,
  values,
  errors,
  onChange,
  keysOnly,
}: {
  platform: Platform;
  values: Keys;
  errors: Keys;
  onChange(key: string, value: string): void;
  keysOnly?: boolean;
}) {
  const name = PLATFORM_NAME[platform];
  const shown = FIELDS[platform].filter(([k]) => !(keysOnly && k === 'displayName'));
  return (
    <>
      {shown.map(([key, label]) => (
        <Field
          key={key}
          id={`${keysOnly ? 'replace' : 'connect'}-${platform}-${key}`}
          label={`${name} ${label}`}
          error={errors[key]}
        >
          {(p) => (
            <Input
              {...p}
              type={OPTIONAL.has(key) ? 'text' : 'password'}
              autoComplete="off"
              value={values[key] ?? ''}
              onChange={(e) => onChange(key, e.target.value)}
            />
          )}
        </Field>
      ))}
    </>
  );
}

function ConnectForm({ platform, onDone }: { platform: Platform; onDone(msg: string): void }) {
  const [values, setValues] = useState<Keys>({});
  const [errors, setErrors] = useState<Keys>({});
  const [failure, setFailure] = useState('');
  const { busy, setBusy } = useBusy();
  const name = PLATFORM_NAME[platform];

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFailure('');
    const missing = Object.fromEntries(
      FIELDS[platform]
        .filter(([k]) => !OPTIONAL.has(k) && !values[k]?.trim())
        .map(([k]) => [k, 'Enter the key.']),
    );
    setErrors(missing);
    if (Object.keys(missing).length > 0) return;
    const credentials = Object.fromEntries(
      FIELDS[platform].flatMap(([k]) => (values[k]?.trim() ? [[k, values[k].trim()]] : [])),
    );
    setBusy(true);
    try {
      await api.post('/chat-workspaces', { platform, credentials });
      setValues({});
      onDone(
        platform === 'slack'
          ? 'Slack app connected. Last step: press Retry in Slack under Event Subscriptions.'
          : 'Teams app connected.',
      );
    } catch (e) {
      const named = fieldErrors(e);
      setErrors(named);
      if (Object.keys(named).length === 0) setFailure(problemMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} noValidate aria-label={`Connect ${name}`}>
      <KeyFields
        platform={platform}
        values={values}
        errors={errors}
        onChange={(k, v) => setValues((s) => ({ ...s, [k]: v }))}
      />
      <ErrorText>{failure}</ErrorText>
      <Button type="submit" disabled={busy}>
        Connect {name}
      </Button>
    </form>
  );
}

function ReplaceDialog({
  target,
  onClose,
  onDone,
}: {
  target: ChatWorkspace | null;
  onClose(): void;
  onDone(msg: string): void;
}) {
  const [values, setValues] = useState<Keys>({});
  const [errors, setErrors] = useState<Keys>({});
  const [failure, setFailure] = useState('');
  const { busy, setBusy } = useBusy();
  const close = () => {
    setValues({});
    setErrors({});
    setFailure('');
    onClose();
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!target) return;
    setFailure('');
    const body = Object.fromEntries(
      FIELDS[target.platform].flatMap(([k]) =>
        k !== 'displayName' && k !== 'tenantId' && values[k]?.trim() ? [[k, values[k].trim()]] : [],
      ),
    );
    if (Object.keys(body).length === 0) return setFailure('Enter at least one new key.');
    setBusy(true);
    try {
      await api.put(`/chat-workspaces/${target.chatWorkspaceLinkId}/credentials`, body);
      const message = `Keys replaced for ${target.displayName}.`;
      close();
      onDone(message);
    } catch (e) {
      const named = fieldErrors(e);
      setErrors(named);
      if (Object.keys(named).length === 0) setFailure(problemMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => !open && close()}
      title={`Replace keys for ${target?.displayName ?? ''}`}
      description="Paste the new keys. Keys you leave empty stay as they are; stored keys are never shown."
    >
      {target ? (
        <form onSubmit={(e) => void submit(e)} noValidate aria-label="Replace keys">
          <KeyFields
            platform={target.platform}
            values={values}
            errors={errors}
            keysOnly
            onChange={(k, v) => setValues((s) => ({ ...s, [k]: v }))}
          />
          <ErrorText>{failure}</ErrorText>
          <div className="flex justify-end gap-2">
            <Button variant="outline" type="button" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              Save keys
            </Button>
          </div>
        </form>
      ) : null}
    </Dialog>
  );
}

export function ChatAppsTab() {
  const apps = useResource<{ chatWorkspaces: ChatWorkspace[] }>('/chat-workspaces');
  // `chatAvailable` is true when chat is switched on for this install.
  const prefs = useResource<{ chatAvailable: boolean }>('/notification-preferences');
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState('');
  const [replacing, setReplacing] = useState<ChatWorkspace | null>(null);
  const [removing, setRemoving] = useState<ChatWorkspace | null>(null);
  const origin = window.location.origin;

  const done = (message: string) => {
    setStatus(message);
    void apps.reload();
  };
  const remove = async (a: ChatWorkspace) => {
    setFailure('');
    try {
      await api.delete(`/chat-workspaces/${a.chatWorkspaceLinkId}`);
      done(`${a.displayName} is removed.`);
    } catch (e) {
      setFailure(problemMessage(e));
    }
  };

  if (prefs.data && !prefs.data.chatAvailable)
    return (
      <p>
        Chat is not switched on for this install. Ask whoever runs it to turn on chat; see the
        deployment guide.
      </p>
    );
  if (apps.error)
    return (
      <div>
        <ErrorText>{problemMessage(apps.error)}</ErrorText>
        <Button variant="outline" onClick={() => void apps.reload()}>
          Retry
        </Button>
      </div>
    );
  if (!apps.data || !prefs.data) return <p>Loading…</p>;

  const list = apps.data.chatWorkspaces;
  return (
    <div className="flex flex-col gap-6">
      <LiveStatus message={status} />
      <ErrorText>{failure}</ErrorText>
      <section aria-labelledby="chat-apps-heading">
        <h2 id="chat-apps-heading" className="mb-2 font-semibold">
          Chat apps
        </h2>
        {list.length === 0 ? (
          <p>No chat apps yet. Connect one below.</p>
        ) : (
          <table className="w-full text-left">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Platform</th>
                <th scope="col">Status</th>
                <th scope="col">Keys</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {list.map((a) => (
                <tr key={a.chatWorkspaceLinkId} aria-label={a.displayName}>
                  <th scope="row">{a.displayName}</th>
                  <td>{PLATFORM_NAME[a.platform]}</td>
                  <td>
                    {a.status === 'active'
                      ? 'Active'
                      : `${PLATFORM_NAME[a.platform]} refused the bot's keys; paste new ones.`}
                  </td>
                  <td>
                    {a.credentialFieldsSet.map((k) => KEY_NAMES[k] ?? k).join(' and ')} are set
                  </td>
                  <td className="flex gap-2">
                    <Button variant="outline" onClick={() => setReplacing(a)}>
                      Replace keys<span className="sr-only"> for {a.displayName}</span>
                    </Button>
                    <Button variant="outline" onClick={() => setRemoving(a)}>
                      Remove<span className="sr-only"> {a.displayName}</span>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section aria-labelledby="chat-addresses-heading">
        <h2 id="chat-addresses-heading" className="mb-2 font-semibold">
          Addresses for your app
        </h2>
        <ul className="list-disc pl-5 text-sm">
          <li>
            Slack events: <code className="break-all">{origin}/chat/slack/events</code>
          </li>
          <li>
            Slack interactivity: <code className="break-all">{origin}/chat/slack/interactions</code>
          </li>
          <li>
            Teams messaging endpoint:{' '}
            <code className="break-all">{origin}/chat/teams/messages</code>
          </li>
        </ul>
        <p className="mt-2 text-sm">
          <a
            className="underline"
            download="slack-app-manifest.json"
            href={`data:application/json;charset=utf-8,${encodeURIComponent(slackManifest(origin))}`}
          >
            Download the Slack app description
          </a>
        </p>
      </section>
      <section aria-labelledby="chat-slack-heading">
        <h2 id="chat-slack-heading" className="mb-2 font-semibold">
          Connect Slack
        </h2>
        <ConnectForm platform="slack" onDone={done} />
      </section>
      <section aria-labelledby="chat-teams-heading">
        <h2 id="chat-teams-heading" className="mb-2 font-semibold">
          Connect Teams
        </h2>
        <ConnectForm platform="teams" onDone={done} />
      </section>
      <ReplaceDialog target={replacing} onClose={() => setReplacing(null)} onDone={done} />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing?.displayName ?? ''}?`}
        description="The bot stops answering this workspace. Its keys and its people's chat links are deleted. This cannot be undone."
        confirmLabel="Remove"
        onConfirm={() => {
          const a = removing;
          if (a) void remove(a);
        }}
      />
    </div>
  );
}
