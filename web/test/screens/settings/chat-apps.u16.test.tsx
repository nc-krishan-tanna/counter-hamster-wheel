/**
 * U16 Settings → Chat apps (BR5.1, BR5.3, BR5.4; WF6): Admins connect a Slack or Teams app by
 * pasting its keys, see the events addresses and the app description, replace keys and remove the
 * app after confirming. Keys are write-only: never shown again, never kept in browser storage.
 */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { bodyOf, problem } from '../../fetch-stub.ts';
import { expectNoAxeViolations } from '../../setup.ts';
import { boot, signedIn } from '../../app/fixtures.tsx';

const BOT = 'xoxb-secret-bot-token-0123456789';
const SECRET = 'signing-secret-0123456789';
const SLACK = (over: Record<string, unknown> = {}) => ({
  chatWorkspaceLinkId: 'cw1',
  platform: 'slack',
  externalWorkspaceId: 'T0001',
  displayName: 'Acme Slack',
  status: 'active',
  linkedAt: '2026-12-01T10:00:00.000Z',
  credentialFieldsSet: ['botToken', 'signingSecret'],
  ...over,
});
const PREFS = { body: { preferences: [], chatAvailable: true } };

const admin = (extra = {}) =>
  signedIn('Admin', {
    'GET /v1/connections': { body: { connections: [], banner: [] } },
    'GET /v1/connector-kinds': { body: { connectorKinds: [] } },
    'GET /v1/notification-preferences': PREFS,
    'GET /v1/chat-workspaces': { body: { chatWorkspaces: [SLACK()] } },
    ...extra,
  });

const openChat = async () => {
  await userEvent.click(await screen.findByRole('tab', { name: 'Chat apps' }));
  return screen.getByRole('tabpanel');
};

describe('settings: Chat apps', () => {
  it('is for Admins only', async () => {
    boot('/settings', signedIn('Approver'));
    expect(await screen.findByText('Only Admins can change settings.')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Chat apps' })).toBeNull();
  });

  it('lists connected apps with status and which keys are set, never the keys', async () => {
    const { container } = boot('/settings', admin());
    const panel = await openChat();
    const row = await within(panel).findByRole('row', { name: 'Acme Slack' });
    expect(row.textContent).toMatch(/Slack/);
    expect(row.textContent).toMatch(/Active/);
    expect(row.textContent).toMatch(/Bot token and signing secret are set/);
    await expectNoAxeViolations(container);
  });

  it('shows the events addresses to copy and the Slack app description to download', async () => {
    const { container } = boot('/settings', admin());
    const panel = await openChat();
    const origin = window.location.origin;
    expect(panel.textContent).toContain(`${origin}/chat/slack/events`);
    expect(panel.textContent).toContain(`${origin}/chat/slack/interactions`);
    expect(panel.textContent).toContain(`${origin}/chat/teams/messages`);
    const link = within(panel).getByRole('link', { name: /Download the Slack app description/ });
    expect(link.getAttribute('download')).toBe('slack-app-manifest.json');
    const manifest = decodeURIComponent((link.getAttribute('href') ?? '').split(',')[1] ?? '');
    expect(manifest).toContain(`${origin}/chat/slack/events`);
    await expectNoAxeViolations(container);
  });

  it('connects a Slack app and forgets the keys afterwards', async () => {
    let linked = false;
    const { container, fetch } = boot(
      '/settings',
      admin({
        'GET /v1/chat-workspaces': () => ({
          body: { chatWorkspaces: linked ? [SLACK()] : [] },
        }),
        'POST /v1/chat-workspaces': () => {
          linked = true;
          return { status: 201, body: { chatWorkspace: SLACK(), created: true } };
        },
      }),
    );
    const panel = await openChat();
    expect(await within(panel).findByText(/No chat apps yet/)).toBeTruthy();
    await userEvent.type(within(panel).getByLabelText('Slack bot token'), BOT);
    await userEvent.type(within(panel).getByLabelText('Slack signing secret'), SECRET);
    await userEvent.click(within(panel).getByRole('button', { name: 'Connect Slack' }));
    expect(bodyOf(fetch, 'POST /v1/chat-workspaces').body).toEqual({
      platform: 'slack',
      credentials: { botToken: BOT, signingSecret: SECRET },
    });
    expect(await screen.findByText(/press Retry in Slack/i)).toBeTruthy();
    expect(await within(panel).findByRole('row', { name: 'Acme Slack' })).toBeTruthy();
    expect((within(panel).getByLabelText('Slack bot token') as HTMLInputElement).value).toBe('');
    expect(document.body.textContent).not.toContain(BOT);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    await expectNoAxeViolations(container);
  });

  it('connects a Teams app with app id, password, tenant id and a display name', async () => {
    const { fetch } = boot(
      '/settings',
      admin({
        'GET /v1/chat-workspaces': { body: { chatWorkspaces: [] } },
        'POST /v1/chat-workspaces': {
          status: 201,
          body: { chatWorkspace: SLACK({ platform: 'teams' }), created: true },
        },
      }),
    );
    const panel = await openChat();
    await userEvent.type(within(panel).getByLabelText('Teams app id'), 'app-1');
    await userEvent.type(within(panel).getByLabelText('Teams app password'), 'pw-1');
    await userEvent.type(within(panel).getByLabelText('Teams tenant id'), 'tenant-1');
    await userEvent.type(within(panel).getByLabelText('Teams display name'), 'Acme Teams');
    await userEvent.click(within(panel).getByRole('button', { name: 'Connect Teams' }));
    expect(bodyOf(fetch, 'POST /v1/chat-workspaces').body).toEqual({
      platform: 'teams',
      credentials: {
        appId: 'app-1',
        appPassword: 'pw-1',
        tenantId: 'tenant-1',
        displayName: 'Acme Teams',
      },
    });
  });

  it('checks the keys are filled in before connecting', async () => {
    const { fetch } = boot('/settings', admin());
    const panel = await openChat();
    await userEvent.click(within(panel).getByRole('button', { name: 'Connect Slack' }));
    expect(await within(panel).findAllByText('Enter the key.')).toHaveLength(2);
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('shows the field the platform refused', async () => {
    const { container } = boot(
      '/settings',
      admin({
        'POST /v1/chat-workspaces': problem(422, 'validation-failed', [
          { field: 'credentials.botToken', message: 'Slack refused this token.' },
        ]),
      }),
    );
    const panel = await openChat();
    await userEvent.type(within(panel).getByLabelText('Slack bot token'), 'bad');
    await userEvent.type(within(panel).getByLabelText('Slack signing secret'), 'bad');
    await userEvent.click(within(panel).getByRole('button', { name: 'Connect Slack' }));
    expect(await within(panel).findByText('Slack refused this token.')).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('replaces the keys of a connected app', async () => {
    const { fetch } = boot(
      '/settings',
      admin({
        'PUT /v1/chat-workspaces/cw1/credentials': { body: { chatWorkspace: SLACK() } },
      }),
    );
    const panel = await openChat();
    const row = await within(panel).findByRole('row', { name: 'Acme Slack' });
    await userEvent.click(within(row).getByRole('button', { name: /Replace keys/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Slack bot token'), BOT);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save keys' }));
    expect(bodyOf(fetch, 'PUT /v1/chat-workspaces/cw1/credentials').body).toEqual({
      botToken: BOT,
    });
    expect(await screen.findByText('Keys replaced for Acme Slack.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('removes an app after confirming', async () => {
    let removed = false;
    const { container } = boot(
      '/settings',
      admin({
        'GET /v1/chat-workspaces': () => ({
          body: { chatWorkspaces: removed ? [] : [SLACK()] },
        }),
        'DELETE /v1/chat-workspaces/cw1': () => {
          removed = true;
          return { status: 204 };
        },
      }),
    );
    const panel = await openChat();
    const row = await within(panel).findByRole('row', { name: 'Acme Slack' });
    await userEvent.click(within(row).getByRole('button', { name: /Remove/ }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm.textContent).toMatch(/keys and its people's chat links/);
    await expectNoAxeViolations(confirm);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('Acme Slack is removed.')).toBeTruthy();
    expect(await within(panel).findByText(/No chat apps yet/)).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('shows a failing app and what to do', async () => {
    const { container } = boot(
      '/settings',
      admin({
        'GET /v1/chat-workspaces': { body: { chatWorkspaces: [SLACK({ status: 'failing' })] } },
      }),
    );
    const panel = await openChat();
    const row = await within(panel).findByRole('row', { name: 'Acme Slack' });
    expect(row.textContent).toMatch(/Slack refused the bot's keys; paste new ones\./);
    await expectNoAxeViolations(container);
  });

  it('says chat is not switched on, and offers no form', async () => {
    const { container } = boot(
      '/settings',
      admin({
        'GET /v1/notification-preferences': { body: { preferences: [], chatAvailable: false } },
      }),
    );
    const panel = await openChat();
    expect(await within(panel).findByText(/Chat is not switched on/)).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: 'Connect Slack' })).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('shows an error with Retry when the list cannot be read', async () => {
    const { container } = boot(
      '/settings',
      admin({ 'GET /v1/chat-workspaces': problem(503, 'unavailable') }),
    );
    const panel = await openChat();
    expect(await within(panel).findByRole('alert')).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Retry' })).toBeTruthy();
    await expectNoAxeViolations(container);
  });
});
