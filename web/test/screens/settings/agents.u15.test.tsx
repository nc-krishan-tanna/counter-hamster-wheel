/**
 * U15 Settings → AI agents (SD6; BR4.1, BR4.2, NFR5.10): Admins list, create and revoke agent
 * accounts. The key is shown once, in the dialog only, and never kept in browser storage.
 */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { bodyOf, problem } from '../../fetch-stub.ts';
import { expectNoAxeViolations } from '../../setup.ts';
import { boot, signedIn } from '../../app/fixtures.tsx';

const KEY = 'ce_test-key-shown-once-0123456789';
const AGENT = (over: Record<string, unknown> = {}) => ({
  serviceAccountId: 'sa1',
  name: 'Docs writer',
  role: 'Contributor',
  status: 'active',
  createdAt: '2026-12-01T10:00:00.000Z',
  createdBy: 'Ada Admin',
  ...over,
});
const LIST = {
  body: {
    serviceAccounts: [
      AGENT(),
      AGENT({ serviceAccountId: 'sa2', name: 'Old bot', role: 'Reader', status: 'deactivated' }),
    ],
  },
};

const admin = (extra = {}) =>
  signedIn('Admin', {
    'GET /v1/connections': { body: { connections: [], banner: [] } },
    'GET /v1/connector-kinds': { body: { connectorKinds: [] } },
    'GET /v1/service-accounts': LIST,
    ...extra,
  });

const openAgents = async () => {
  await userEvent.click(await screen.findByRole('tab', { name: 'AI agents' }));
  return screen.getByRole('tabpanel');
};

describe('settings: AI agents', () => {
  it('is for Admins only', async () => {
    boot('/settings', signedIn('Approver'));
    expect(await screen.findByText('Only Admins can change settings.')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'AI agents' })).toBeNull();
  });

  it('lists agents with name, role, status, creator and created date', async () => {
    const { container } = boot('/settings', admin());
    const panel = await openAgents();
    const row = await within(panel).findByRole('row', { name: 'Docs writer' });
    expect(row.textContent).toMatch(/Contributor/);
    expect(row.textContent).toMatch(/Active/);
    expect(row.textContent).toMatch(/Ada Admin/);
    expect(row.textContent).toContain(new Date('2026-12-01T10:00:00.000Z').toLocaleDateString());
    const old = within(panel).getByRole('row', { name: 'Old bot' });
    expect(old.textContent).toMatch(/Reader/);
    expect(old.textContent).toMatch(/Deactivated/);
    expect(within(old).queryByRole('button', { name: /Revoke/ })).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('shows the key once with copy, the MCP address and a Claude example; closing clears it', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { container, fetch } = boot(
      '/settings',
      admin({
        'POST /v1/service-accounts': {
          status: 201,
          body: { serviceAccountId: 'sa3', name: 'Helpdesk', role: 'Reader', token: KEY },
        },
      }),
    );
    const panel = await openAgents();
    await userEvent.type(within(panel).getByLabelText('Name'), 'Helpdesk');
    await userEvent.selectOptions(within(panel).getByLabelText('Role'), 'Reader');
    await userEvent.click(within(panel).getByRole('button', { name: 'Create agent' }));
    expect(bodyOf(fetch, 'POST /v1/service-accounts').body).toEqual({
      name: 'Helpdesk',
      role: 'Reader',
    });

    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain(KEY);
    expect(dialog.textContent).toContain(`${window.location.origin}/mcp`);
    expect(dialog.textContent).toMatch(/claude mcp add --transport http/);
    expect(dialog.textContent).toMatch(/shown only once/i);
    // An open modal hides the page behind it; it is checked on its own, as U19's tests do.
    await expectNoAxeViolations(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Copy key' }));
    expect(writeText).toHaveBeenCalledWith(KEY);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.textContent).not.toContain(KEY);
    // The list was read again from the server, which never sends a key.
    await vi.waitFor(() =>
      expect(
        fetch.mock.calls.filter(([input]) => String(input).endsWith('/v1/service-accounts')).length,
      ).toBeGreaterThanOrEqual(3),
    );
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(KEY);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(window.location.href).not.toContain(KEY);
    await expectNoAxeViolations(container);
  });

  it('checks the name and role before creating', async () => {
    const { fetch } = boot('/settings', admin());
    const panel = await openAgents();
    await userEvent.click(within(panel).getByRole('button', { name: 'Create agent' }));
    expect(await within(panel).findByText('Enter a name.')).toBeTruthy();
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('revokes after confirming and shows the agent deactivated', async () => {
    let revoked = false;
    const { container } = boot(
      '/settings',
      admin({
        'GET /v1/service-accounts': () =>
          revoked
            ? { body: { serviceAccounts: [AGENT({ status: 'deactivated' })] } }
            : { body: { serviceAccounts: [AGENT()] } },
        'DELETE /v1/service-accounts/sa1': () => {
          revoked = true;
          return { status: 204 };
        },
      }),
    );
    const panel = await openAgents();
    const row = await within(panel).findByRole('row', { name: 'Docs writer' });
    await userEvent.click(within(row).getByRole('button', { name: /Revoke/ }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm.textContent).toMatch(/stops working at once/);
    await expectNoAxeViolations(confirm);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Revoke' }));
    expect(await screen.findByText('Docs writer is deactivated.')).toBeTruthy();
    await vi.waitFor(() =>
      expect(
        within(screen.getByRole('row', { name: 'Docs writer' })).getByText('Deactivated'),
      ).toBeTruthy(),
    );
    await expectNoAxeViolations(container);
  });

  it('shows an empty state', async () => {
    const { container } = boot(
      '/settings',
      admin({ 'GET /v1/service-accounts': { body: { serviceAccounts: [] } } }),
    );
    const panel = await openAgents();
    expect(await within(panel).findByText(/No AI agents yet/)).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('shows an error with Retry', async () => {
    const { container } = boot(
      '/settings',
      admin({ 'GET /v1/service-accounts': problem(503, 'unavailable') }),
    );
    const panel = await openAgents();
    expect(await within(panel).findByRole('alert')).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Retry' })).toBeTruthy();
    await expectNoAxeViolations(container);
  });
});
