/**
 * 17d Settings (S9, S17; WF5): Admins only. Connections, People and roles, Privacy, AI model,
 * Brand, Background jobs, Support access. No secret is ever rendered (NFR5.3).
 */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { bodyOf, problem } from '../fetch-stub.ts';
import { expectNoAxeViolations } from '../setup.ts';
import { boot, PUBLIC_ORG, SETTINGS, signedIn } from '../app/fixtures.tsx';

const CONN = (over: Record<string, unknown> = {}) => ({
  connectionId: 'c1',
  kindId: 'confluence',
  displayName: 'Wiki',
  scopes: [],
  state: 'active',
  health: 'ok',
  failureKind: null,
  lastError: null,
  lastSyncAt: '2026-01-02T10:00:00.000Z',
  failingOverAnHour: false,
  providerUnavailable: false,
  pushActive: false,
  builtIn: false,
  credentialFieldsSet: ['token'],
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over,
});
const KINDS = {
  body: {
    connectorKinds: [
      {
        kindId: 'confluence',
        displayName: 'Confluence',
        scopeKinds: ['space'],
        credentialFields: [{ name: 'token', label: 'API token', secret: true }],
        pushMode: 'none',
      },
      {
        kindId: 'chatgpt-projects',
        displayName: 'ChatGPT projects',
        scopeKinds: ['project'],
        credentialFields: [],
        pushMode: 'none',
      },
    ],
  },
};

const admin = (extra = {}) =>
  signedIn('Admin', {
    'GET /v1/connections': { body: { connections: [CONN()], banner: [] } },
    'GET /v1/connector-kinds': KINDS,
    'GET /v1/users': {
      body: {
        users: [
          {
            userId: 'u1',
            name: 'Ada Admin',
            email: 'admin@acme.example',
            role: 'Admin',
            status: 'active',
          },
          {
            userId: 'u2',
            name: 'Pat Person',
            email: 'pat@acme.example',
            role: 'Contributor',
            status: 'active',
          },
        ],
        nextCursor: null,
      },
    },
    'GET /v1/invitations': {
      body: {
        invitations: [
          {
            invitationId: 'inv1',
            email: 'new@acme.example',
            role: 'Reader',
            sentAt: '2026-01-01T00:00:00.000Z',
            expiresAt: '2026-01-08T00:00:00.000Z',
          },
        ],
        nextCursor: null,
      },
    },
    'GET /v1/groups': {
      body: {
        groups: [{ groupId: 'g1', name: 'Safety team', role: 'Approver', memberUserIds: ['u2'] }],
      },
    },
    'GET /v1/dead-letters': {
      body: {
        deadLetters: [
          {
            deadLetterId: 'upload.process.dead/1',
            type: 'upload.process',
            error: 'Timed out',
            attempts: 3,
            failedAt: '2026-01-03T00:00:00.000Z',
          },
        ],
        nextCursor: null,
      },
    },
    'GET /v1/settings/ai-model': { body: { configured: false, notice: 'Not set up' } },
    // U9: the AI tab also shows extraction's status.
    'GET /v1/settings/ai/extraction-status': {
      body: {
        waiting: [],
        oldestWaitingSince: null,
        waitingOverDay: false,
        backfillLeft: 0,
        passagesToday: 0,
        dailyPassageCap: 2000,
      },
    },
    'GET /v1/organisation/support-access': { body: { entries: [], nextCursor: null } },
    ...extra,
  });

const openTab = async (name: string) => {
  await userEvent.click(await screen.findByRole('tab', { name }));
  return screen.getByRole('tabpanel');
};

describe('settings', () => {
  it('is for Admins only', async () => {
    boot('/settings', signedIn('Contributor'));
    expect(await screen.findByText('Only Admins can change settings.')).toBeTruthy();
  });

  it('shows each connection state in words, and never a secret', async () => {
    const { container } = boot(
      '/settings',
      admin({
        'GET /v1/connections': {
          body: {
            connections: [
              CONN(),
              CONN({
                connectionId: 'c2',
                displayName: 'Drive',
                health: 'failed',
                lastError: { code: 'auth', message: 'Token expired' },
                failingOverAnHour: true,
              }),
              CONN({ connectionId: 'c3', displayName: 'Old wiki', state: 'disabled' }),
              CONN({
                connectionId: 'c4',
                displayName: 'New wiki',
                health: 'waiting-first-sync',
                lastSyncAt: null,
              }),
              CONN({
                connectionId: 'c5',
                displayName: 'ChatGPT',
                kindId: 'chatgpt-projects',
                credentialFieldsSet: [],
                health: 'waiting-first-sync',
              }),
            ],
            banner: ['Drive'],
          },
        },
      }),
    );
    const list = await screen.findByTestId('connections');
    const row = (name: string) => within(list).getByRole('listitem', { name });
    expect(row('Wiki').textContent).toMatch(/Connected/);
    expect(row('Drive').textContent).toMatch(/Failed.*Token expired/);
    expect(row('Drive').textContent).toMatch(/failing for over an hour/i);
    expect(row('Old wiki').textContent).toMatch(/Disabled/);
    expect(row('New wiki').textContent).toMatch(/Waiting for first sync/);
    expect(row('ChatGPT').textContent).toMatch(/Import only/);
    expect(row('Wiki').textContent).toMatch(/API token: set/);
    expect(screen.getByRole('alert').textContent).toMatch(/Drive/);
    await expectNoAxeViolations(container);
  });

  it('syncs, disables and removes a connection', async () => {
    const { fetch } = boot(
      '/settings',
      admin({
        'POST /v1/connections/c1/sync': { status: 202, body: {} },
        'PATCH /v1/connections/c1': { body: CONN({ state: 'disabled' }) },
        'DELETE /v1/connections/c1': { status: 204 },
      }),
    );
    const row = await screen.findByRole('listitem', { name: 'Wiki' });
    await userEvent.click(within(row).getByRole('button', { name: /Sync now/ }));
    expect(await screen.findByText('Sync queued for Wiki.')).toBeTruthy();
    await userEvent.click(within(row).getByRole('button', { name: /Disable/ }));
    await vi.waitFor(() =>
      expect(bodyOf(fetch, 'PATCH /v1/connections/c1').body).toEqual({ state: 'disabled' }),
    );
    await userEvent.click(within(row).getByRole('button', { name: /Remove/ }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toMatch(/cannot be undone/);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await vi.waitFor(() =>
      expect(
        fetch.mock.calls.some(
          ([u, i]) => String(u).endsWith('/v1/connections/c1') && i?.method === 'DELETE',
        ),
      ).toBe(true),
    );
  });

  it('chooses scopes from what the account offers', async () => {
    const { fetch } = boot(
      '/settings',
      admin({
        'GET /v1/connections/c1/scope-options': {
          body: {
            scopeOptions: [
              { scopeId: 's1', kind: 'space', label: 'Safety' },
              { scopeId: 's2', kind: 'space', label: 'HR' },
            ],
          },
        },
        'PATCH /v1/connections/c1': { body: CONN() },
      }),
    );
    const row = await screen.findByRole('listitem', { name: 'Wiki' });
    await userEvent.click(within(row).getByRole('button', { name: /Choose what to sync/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: 'Safety' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await vi.waitFor(() =>
      expect(bodyOf(fetch, 'PATCH /v1/connections/c1').body).toEqual({ scopes: ['s1'] }),
    );
  });

  it('adds a connection only when the credentials pass, saying nothing was stored otherwise', async () => {
    const { fetch } = boot(
      '/settings',
      admin({
        'POST /v1/connections': problem(422, 'validation-failed', [
          { field: 'credentials.token', message: 'The token was refused.' },
        ]),
      }),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Add a connection' }));
    const form = await screen.findByRole('form', { name: 'Add a connection' });
    await userEvent.type(within(form).getByLabelText('Name'), 'Team wiki');
    await userEvent.type(within(form).getByLabelText('API token'), 'secret-value');
    await userEvent.click(within(form).getByRole('button', { name: 'Test and connect' }));
    expect(await within(form).findByText('The token was refused.')).toBeTruthy();
    expect(within(form).getByRole('alert').textContent).toMatch(/Nothing was stored/);
    expect(bodyOf(fetch, 'POST /v1/connections').body).toEqual({
      kindId: 'confluence',
      displayName: 'Team wiki',
      credentials: { token: 'secret-value' },
    });
  });

  it('shows import reports for an import-only connection', async () => {
    boot(
      '/settings',
      admin({
        'GET /v1/connections': {
          body: {
            connections: [
              CONN({
                connectionId: 'c5',
                displayName: 'ChatGPT',
                kindId: 'chatgpt-projects',
                credentialFieldsSet: [],
              }),
            ],
            banner: [],
          },
        },
        'GET /v1/connections/c5/exports': {
          body: {
            imports: [
              {
                exportImportId: 'e1',
                status: 'done',
                counts: {
                  conversations: 13,
                  imported: 12,
                  unchanged: 0,
                  skipped: 1,
                  outsideProjects: 0,
                },
                problems: {
                  items: [{ conversationId: 'x', title: 'Budget chat', reason: 'Too long' }],
                  more: 0,
                },
                refusedReason: null,
                createdAt: '2026-01-02T00:00:00.000Z',
              },
            ],
          },
        },
      }),
    );
    const row = await screen.findByRole('listitem', { name: 'ChatGPT' });
    await userEvent.click(within(row).getByRole('button', { name: /Imports/ }));
    expect(await screen.findByText(/12 imported, 1 skipped/)).toBeTruthy();
    expect(screen.getByText(/Budget chat: Too long/)).toBeTruthy();
  });
});

describe('people and roles', () => {
  it('changes a role and lists pending invitations with resend and cancel', async () => {
    const { fetch, container } = boot(
      '/settings',
      admin({
        'PATCH /v1/users/u2': { body: { userId: 'u2', role: 'Approver' } },
        'POST /v1/invitations/inv1/resend': { body: {} },
      }),
    );
    const panel = await openTab('People and roles');
    const pat = await within(panel).findByRole('row', { name: /Pat Person/ });
    await userEvent.selectOptions(
      within(pat).getByRole('combobox', { name: /Role for Pat Person/ }),
      'Approver',
    );
    await vi.waitFor(() =>
      expect(bodyOf(fetch, 'PATCH /v1/users/u2').body).toEqual({ role: 'Approver' }),
    );
    const invites = within(panel).getByRole('region', { name: 'Pending invitations' });
    expect(invites.textContent).toMatch(/new@acme.example.*Reader/);
    await userEvent.click(within(invites).getByRole('button', { name: /Resend/ }));
    expect(await screen.findByText('Invitation to new@acme.example sent again.')).toBeTruthy();
    expect(within(panel).getByText(/Safety team.*Approver.*1 member/)).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('deactivates after showing what the person owns', async () => {
    const { fetch } = boot(
      '/settings',
      admin({
        'GET /v1/users/u2/ownership': {
          body: {
            itemCount: 2,
            items: [
              { itemId: 'i1', title: 'Fire drill' },
              { itemId: 'i2', title: 'Visitors' },
            ],
            waitingProposalCount: 1,
          },
        },
        'PATCH /v1/users/u2': { body: { userId: 'u2', status: 'deactivated' } },
      }),
    );
    const panel = await openTab('People and roles');
    const pat = await within(panel).findByRole('row', { name: /Pat Person/ });
    await userEvent.click(within(pat).getByRole('button', { name: /Deactivate/ }));
    const dialog = await screen.findByRole('alertdialog');
    expect(await within(dialog).findByText(/owns 2 items.*Fire drill.*Visitors/)).toBeTruthy();
    expect(dialog.textContent).toMatch(/1 proposal waits for their approval/);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Deactivate' }));
    await vi.waitFor(() =>
      expect(bodyOf(fetch, 'PATCH /v1/users/u2').body).toEqual({ status: 'deactivated' }),
    );
  });
});

describe('privacy', () => {
  it('previews what a preset sets before saving it', async () => {
    const { fetch } = boot(
      '/settings',
      admin({ 'PUT /v1/settings/organisation': { body: { ...SETTINGS, privacyPreset: 'gdpr' } } }),
    );
    const panel = await openTab('Privacy');
    await userEvent.click(within(panel).getByRole('radio', { name: 'GDPR' }));
    expect(within(panel).getByTestId('preset-preview').textContent).toMatch(
      /raw content kept 90 days.*personal-data requests on/i,
    );
    await userEvent.click(within(panel).getByRole('button', { name: 'Save privacy settings' }));
    await vi.waitFor(() =>
      expect(bodyOf(fetch, 'PUT /v1/settings/organisation').body).toEqual({
        privacyPreset: 'gdpr',
      }),
    );
    expect(within(panel).getByRole('link', { name: /Admin activity/ })).toBeTruthy();
  });

  it('asks what to do with existing raw content when switching to excerpts only', async () => {
    const { fetch } = boot(
      '/settings',
      admin({ 'PUT /v1/settings/organisation': { body: SETTINGS } }),
    );
    const panel = await openTab('Privacy');
    await userEvent.click(within(panel).getByRole('radio', { name: /Keep excerpts only/ }));
    await userEvent.click(within(panel).getByRole('button', { name: 'Save privacy settings' }));
    expect(
      within(panel).getByText('Choose what happens to raw content already stored.'),
    ).toBeTruthy();
    await userEvent.click(within(panel).getByRole('radio', { name: /Delete it/ }));
    await userEvent.click(within(panel).getByRole('button', { name: 'Save privacy settings' }));
    await vi.waitFor(() =>
      expect(bodyOf(fetch, 'PUT /v1/settings/organisation').body).toEqual({
        sensitiveContentPolicy: 'discard-raw-keep-excerpt',
        existingRawContent: 'delete',
      }),
    );
  });
});

describe('AI model', () => {
  it('saves and tests, shows the result, and keeps the key write-only', async () => {
    const { fetch } = boot(
      '/settings',
      admin({
        'GET /v1/settings/ai-model': {
          body: {
            configured: true,
            main: {
              connection: 'provider',
              provider: 'anthropic',
              model: 'claude-x',
              keyStatus: { set: true, setAt: '2026-01-01T00:00:00.000Z', needsReentry: false },
            },
            status: 'ok',
            notice: '',
          },
        },
        'PUT /v1/settings/ai-model': {
          body: {
            configured: true,
            main: {
              connection: 'provider',
              provider: 'anthropic',
              model: 'claude-y',
              keyStatus: { set: true },
            },
            lastTestResult: {
              outcome: 'error',
              tier: 'main',
              message: 'Model not found',
              durationMs: 20,
            },
          },
        },
      }),
    );
    const panel = await openTab('AI model');
    const key = (await within(panel).findByLabelText('Replace key')) as HTMLInputElement;
    expect(key.value).toBe('');
    expect(within(panel).getByText(/Key set on .*never shown again/)).toBeTruthy();
    await userEvent.clear(within(panel).getByLabelText('Model'));
    await userEvent.type(within(panel).getByLabelText('Model'), 'claude-y');
    await userEvent.click(within(panel).getByRole('button', { name: 'Save and test' }));
    expect(
      await within(panel).findByText('Saved. The connection test failed: Model not found'),
    ).toBeTruthy();
    expect(bodyOf(fetch, 'PUT /v1/settings/ai-model').body).toEqual({
      main: { connection: 'provider', provider: 'anthropic', model: 'claude-y' },
    });
  });
});

describe('brand', () => {
  it('uploads a logo, then saves it with the colour; a contrast refusal shows under the colour', async () => {
    let refuse = true;
    const { fetch } = boot(
      '/settings',
      admin({
        'POST /v1/settings/organisation/logo': { status: 201, body: { logoRef: 'logo-1' } },
        'PUT /v1/settings/organisation': () =>
          refuse
            ? problem(422, 'validation-failed', [
                { field: 'primaryColour', message: 'Contrast below 4.5:1 against the dark theme.' },
              ])
            : { body: { ...SETTINGS, logoRef: 'logo-1', primaryColour: '#1d4ed8' } },
      }),
    );
    const panel = await openTab('Brand');
    await userEvent.upload(
      within(panel).getByLabelText('Logo'),
      new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }),
    );
    expect(await within(panel).findByText('Logo uploaded. Save to use it.')).toBeTruthy();
    expect(
      (
        fetch.mock.calls.find(([u]) => String(u).endsWith('/organisation/logo'))?.[1]
          ?.body as FormData
      ).get('file'),
    ).toBeInstanceOf(File);
    await userEvent.type(within(panel).getByLabelText('Brand colour'), '#ffff00');
    await userEvent.click(within(panel).getByRole('button', { name: 'Save brand' }));
    expect(
      await within(panel).findByText('Contrast below 4.5:1 against the dark theme.'),
    ).toBeTruthy();
    refuse = false;
    await userEvent.clear(within(panel).getByLabelText('Brand colour'));
    await userEvent.type(within(panel).getByLabelText('Brand colour'), '#1d4ed8');
    await userEvent.click(within(panel).getByRole('button', { name: 'Save brand' }));
    expect(await within(panel).findByText('Brand saved.')).toBeTruthy();
    expect(bodyOf(fetch, 'PUT /v1/settings/organisation', 1).body).toEqual({
      logoRef: 'logo-1',
      primaryColour: '#1d4ed8',
    });
  });
});

describe('background jobs', () => {
  it('retries a failed job and discards one with a reason', async () => {
    const { fetch, container } = boot(
      '/settings',
      admin({
        'POST /v1/dead-letters/upload.process.dead%2F1/retry': { status: 202, body: {} },
        'POST /v1/dead-letters/upload.process.dead%2F1/discard': { status: 204 },
      }),
    );
    const panel = await openTab('Background jobs');
    const row = await within(panel).findByRole('row', { name: /upload.process/ });
    expect(row.textContent).toMatch(/Timed out.*3/);
    await userEvent.click(within(row).getByRole('button', { name: /Retry/ }));
    expect(await screen.findByText('upload.process queued to run again.')).toBeTruthy();
    await userEvent.click(within(row).getByRole('button', { name: /Discard/ }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'Bad file');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Discard' }));
    await vi.waitFor(() =>
      expect(bodyOf(fetch, 'POST /v1/dead-letters/upload.process.dead%2F1/discard').body).toEqual({
        reason: 'Bad file',
      }),
    );
    await expectNoAxeViolations(container);
  });
});

describe('support access', () => {
  it('is shown on the hosted service only, read-only', async () => {
    boot(
      '/settings',
      admin({
        'GET /v1/organisation/public': { body: { ...PUBLIC_ORG, hosted: true } },
        'GET /v1/organisation/support-access': {
          body: {
            entries: [
              {
                supportAccessId: 'sa1',
                operatorId: 'op-7',
                subjectRef: 'item:i1',
                reason: 'Ticket 42',
                openedAt: '2026-01-04T00:00:00.000Z',
              },
            ],
            nextCursor: null,
          },
        },
      }),
    );
    const panel = await openTab('Support access');
    expect(await within(panel).findByText(/op-7.*item:i1.*Ticket 42/)).toBeTruthy();
    expect(within(panel).queryByRole('button')).toBeNull();
  });

  it('is not offered self-hosted', async () => {
    boot('/settings', admin());
    await screen.findByRole('tab', { name: 'Connections' });
    expect(screen.queryByRole('tab', { name: 'Support access' })).toBeNull();
  });
});
