/**
 * 17g Hosted screens: sign-up (S14; availability asked only once the address matches the
 * pattern, errors under fields), suspended (S16), no organisation, and the operator console
 * (S18: sign-in, organisations with storage, suspend, reactivate and open for support with a
 * required reason, the read-only support view with its banner).
 */
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OperatorApp } from '../../src/screens/operator/OperatorApp.tsx';
import { bodyOf, problem, stubFetch } from '../fetch-stub.ts';
import { expectNoAxeViolations } from '../setup.ts';
import { boot } from '../app/fixtures.tsx';

const bare = (extra = {}) => ({
  'GET /v1/organisation/public': problem(404, 'not-found'),
  'GET /v1/signup': { body: {} },
  ...extra,
});

describe('sign-up', () => {
  let user: ReturnType<typeof userEvent.setup>;
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const checks = (fetch: ReturnType<typeof stubFetch>) =>
    fetch.mock.calls
      .map(([u]) => new URL(String(u), 'http://localhost'))
      .filter((u) => u.pathname === '/v1/signup/address-availability');

  it('suggests the address from the name and checks it 300 ms after typing, only once it matches', async () => {
    const { fetch, container } = boot(
      '/',
      bare({
        'GET /v1/signup/address-availability': (init: { url: string }) =>
          new URL(init.url).searchParams.get('address') === 'acme'
            ? { body: { available: false, suggestion: 'acme-ltd' } }
            : { body: { available: true } },
      }),
    );
    expect(await screen.findByRole('heading', { name: 'Create your organisation' })).toBeTruthy();
    await expectNoAxeViolations(container);
    await user.type(screen.getByLabelText('Organisation name'), 'Ac');
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect((screen.getByLabelText('Address') as HTMLInputElement).value).toBe('ac');
    expect(checks(fetch)).toHaveLength(0);
    await user.type(screen.getByLabelText('Organisation name'), 'me');
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(checks(fetch)).toHaveLength(0);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(await screen.findByText('Taken, try acme-ltd')).toBeTruthy();
    expect(checks(fetch)).toHaveLength(1);
    await user.clear(screen.getByLabelText('Address'));
    await user.type(screen.getByLabelText('Address'), 'acme-hq');
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(await screen.findByText('Available')).toBeTruthy();
    expect(checks(fetch).at(-1)?.searchParams.get('address')).toBe('acme-hq');
  });

  it('names missing fields under each one and focuses the first', async () => {
    const { fetch } = boot('/', bare());
    await user.click(await screen.findByRole('button', { name: 'Create organisation' }));
    expect(screen.getByText('Enter a name of 1 to 120 characters.')).toBeTruthy();
    expect(screen.getByText('Enter your work email.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('Organisation name'));
    expect(
      fetch.mock.calls.some(([u, i]) => String(u).endsWith('/v1/signup') && i?.method === 'POST'),
    ).toBe(false);
  });

  it("puts the server's refusal under the field it names", async () => {
    const { fetch } = boot(
      '/',
      bare({
        'GET /v1/signup/address-availability': { body: { available: true } },
        'POST /v1/signup': problem(409, 'address-taken'),
      }),
    );
    await user.type(await screen.findByLabelText('Organisation name'), 'Acme');
    await user.type(screen.getByLabelText('Your name'), 'Ada');
    await user.type(screen.getByLabelText('Work email'), 'ada@acme.example');
    await user.click(screen.getByRole('button', { name: 'Create organisation' }));
    const address = screen.getByLabelText('Address');
    await vi.waitFor(() => expect(address.getAttribute('aria-invalid')).toBe('true'));
    expect(
      document.getElementById(address.getAttribute('aria-describedby')?.split(' ')[0] ?? '')
        ?.textContent,
    ).toBe('This address is taken.');
    expect(bodyOf(fetch, 'POST /v1/signup').body).toEqual({
      organisationName: 'Acme',
      address: 'acme',
      adminName: 'Ada',
      adminEmail: 'ada@acme.example',
    });
  });
});

describe('suspended and unknown addresses', () => {
  it('replaces every screen while suspended, saying the knowledge is kept', async () => {
    const { container } = boot('/items', {
      'GET /v1/organisation/public': { body: { name: 'Acme', status: 'suspended' } },
    });
    expect(await screen.findByRole('heading', { name: 'Acme is suspended' })).toBeTruthy();
    expect(screen.getByText(/knowledge is kept unchanged/)).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('says there is no organisation at an unknown address', async () => {
    const { container } = boot('/', {
      'GET /v1/organisation/public': problem(404, 'not-found'),
      'GET /v1/signup': problem(404, 'not-found'),
    });
    expect(await screen.findByText(/There is no organisation at this address/)).toBeTruthy();
    await expectNoAxeViolations(container);
  });
});

describe('operator console', () => {
  const ORGS = {
    body: {
      organisations: [
        {
          organisationId: 'o1',
          name: 'Acme',
          address: 'acme',
          status: 'active',
          people: 4,
          items: 120,
          storageBytes: 3_500_000,
        },
        {
          organisationId: 'o2',
          name: 'Beta',
          address: 'beta',
          status: 'suspended',
          people: 2,
          items: 9,
          storageBytes: 0,
        },
      ],
      nextCursor: null,
    },
  };

  it('signs in with password and code in one step', async () => {
    let signedIn = false;
    const fetch = stubFetch({
      'GET /operator/organisations': () => (signedIn ? ORGS : problem(401, 'unauthenticated')),
      'POST /operator/sign-in': () => {
        signedIn = true;
        return { body: {} };
      },
    });
    const { container } = render(<OperatorApp />);
    const form = await screen.findByRole('form', { name: 'Operator sign-in' });
    await expectNoAxeViolations(container);
    await userEvent.type(within(form).getByLabelText('Email'), 'op@service.example');
    await userEvent.type(within(form).getByLabelText('Password'), 'pw');
    await userEvent.type(within(form).getByLabelText('Authenticator code'), '123456');
    await userEvent.click(within(form).getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Organisations' })).toBeTruthy();
    expect(bodyOf(fetch, 'POST /operator/sign-in').body).toEqual({
      email: 'op@service.example',
      password: 'pw',
      code: '123456',
    });
    expect(fetch.mock.calls.every(([u]) => !String(u).includes('/v1/'))).toBe(true);
  });

  it('lists organisations with storage and suspends one with a reason', async () => {
    const fetch = stubFetch({
      'GET /operator/organisations': ORGS,
      'PUT /operator/organisations/o1/suspension': { body: { status: 'suspended', changed: true } },
    });
    const { container } = render(<OperatorApp />);
    const acme = await screen.findByRole('row', { name: /Acme/ });
    expect(acme.textContent).toMatch(/4 people.*120 items.*3\.3 MB.*Active/);
    expect(screen.getByRole('row', { name: /Beta/ }).textContent).toMatch(/Suspended/);
    await expectNoAxeViolations(container);
    await userEvent.click(within(acme).getByRole('button', { name: /Suspend/ }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Suspend Acme?' });
    const confirm = within(dialog).getByRole('button', { name: 'Suspend' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'Unpaid invoice');
    await userEvent.click(confirm);
    await vi.waitFor(() =>
      expect(bodyOf(fetch, 'PUT /operator/organisations/o1/suspension').body).toEqual({
        reason: 'Unpaid invoice',
      }),
    );
  });

  it('reactivates a suspended organisation with a reason', async () => {
    const fetch = stubFetch({
      'GET /operator/organisations': ORGS,
      'DELETE /operator/organisations/o2/suspension': { body: { status: 'active', changed: true } },
    });
    render(<OperatorApp />);
    const beta = await screen.findByRole('row', { name: /Beta/ });
    await userEvent.click(within(beta).getByRole('button', { name: /Reactivate/ }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'Paid');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reactivate' }));
    await vi.waitFor(() =>
      expect(bodyOf(fetch, 'DELETE /operator/organisations/o2/suspension').body).toEqual({
        reason: 'Paid',
      }),
    );
  });

  it('opens a read-only support view with its banner after a reason', async () => {
    stubFetch({
      'GET /operator/organisations': ORGS,
      'POST /operator/organisations/o1/support-sessions': {
        status: 201,
        body: { supportSessionId: 's1' },
      },
      'GET /operator/support-sessions/s1/items': {
        body: { results: [{ itemId: 'i1', title: 'Fire drill' }] },
      },
    });
    const { container } = render(<OperatorApp />);
    const acme = await screen.findByRole('row', { name: /Acme/ });
    await userEvent.click(within(acme).getByRole('button', { name: /Open for support/ }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'Ticket 42');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Open for support' }));
    expect(
      await screen.findByText(/Support access: recorded and visible to Acme's Admins/),
    ).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Search approved items'), 'fire');
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('Fire drill')).toBeTruthy();
    await expectNoAxeViolations(container);
  });
});
