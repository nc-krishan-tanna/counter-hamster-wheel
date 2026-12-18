/**
 * S9 and S17 Settings (WF5), Admins only: tabs for Connections, People and roles, AI agents (U15),
 * Chat apps (U16), Privacy, AI model, Brand, Background jobs and, on the hosted service, Support access.
 */
import { Tabs } from 'radix-ui';
import { isAdmin, useApp } from '../../app/context.ts';
import { Button } from '../../components/ui/button.tsx';
import { ErrorText } from '../../components/ui/field.tsx';
import { useResource } from '../../lib/use-resource.ts';
import { problemMessage } from '../../problem-message.ts';
import { ExtractionPanel } from '../extraction/ExtractionPanel.tsx';
import { AgentsTab } from './AgentsTab.tsx';
import { ChatAppsTab } from './ChatAppsTab.tsx';
import { ConnectionsTab } from './ConnectionsTab.tsx';
import { AiModelForm } from './forms.tsx';
import {
  BrandTab,
  JobsTab,
  PrivacyTab,
  SupportTab,
  type OrgSettings,
} from './OrganisationTabs.tsx';
import { PeopleTab } from './PeopleTab.tsx';

const trigger =
  'rounded-t border-b-2 border-transparent px-3 py-2 data-[state=active]:border-blue-700 data-[state=active]:font-semibold';

export function SettingsPage() {
  const { me, organisation } = useApp();
  const settings = useResource<OrgSettings>(isAdmin(me) ? '/settings/organisation' : null);
  if (!isAdmin(me)) return <p>Only Admins can change settings.</p>;

  const needsSettings = (render: (s: OrgSettings) => React.ReactNode) =>
    settings.data ? (
      render(settings.data)
    ) : settings.error ? (
      <div>
        <ErrorText>{problemMessage(settings.error)}</ErrorText>
        <Button variant="outline" onClick={() => void settings.reload()}>
          Retry
        </Button>
      </div>
    ) : (
      <p>Loading…</p>
    );
  const tabs: [string, string, () => React.ReactNode][] = [
    ['connections', 'Connections', () => <ConnectionsTab />],
    ['people', 'People and roles', () => <PeopleTab />],
    ['agents', 'AI agents', () => <AgentsTab />],
    ['chat', 'Chat apps', () => <ChatAppsTab />],
    [
      'privacy',
      'Privacy',
      () => needsSettings((s) => <PrivacyTab settings={s} onSaved={(n) => settings.set(n)} />),
    ],
    [
      'ai',
      'AI model',
      () => (
        <>
          <AiModelForm />
          <ExtractionPanel />
        </>
      ),
    ],
    [
      'brand',
      'Brand',
      () => needsSettings((s) => <BrandTab settings={s} onSaved={(n) => settings.set(n)} />),
    ],
    ['jobs', 'Background jobs', () => <JobsTab />],
    ...(organisation.hosted
      ? [
          ['support', 'Support access', () => <SupportTab />] as [
            string,
            string,
            () => React.ReactNode,
          ],
        ]
      : []),
  ];

  return (
    <section aria-labelledby="settings-heading">
      <h1 id="settings-heading" className="mb-4 text-2xl font-semibold">
        Settings
      </h1>
      <Tabs.Root defaultValue="connections">
        <Tabs.List
          aria-label="Settings sections"
          className="mb-4 flex flex-wrap gap-1 border-b border-slate-300 dark:border-slate-700"
        >
          {tabs.map(([value, label]) => (
            <Tabs.Trigger key={value} value={value} className={trigger}>
              {label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        {tabs.map(([value, , render]) => (
          <Tabs.Content key={value} value={value}>
            {render()}
          </Tabs.Content>
        ))}
      </Tabs.Root>
    </section>
  );
}
