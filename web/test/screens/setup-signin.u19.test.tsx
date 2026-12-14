/**
 * 17f First-run setup (S12; WF7) and sign-in (S15; WF2): wizard steps, skip, back, resume from
 * `setupStep`, finish; the first Admin on a self-hosted install; sign-in under the
 * organisation's name, refusal reasons in text, "Wrong organisation?" only when hosted.
 */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { bodyOf, problem } from '../fetch-stub.ts';
import { expectNoAxeViolations } from '../setup.ts';
import { boot, PUBLIC_ORG, SESSION, SETTINGS, signedIn } from '../app/fixtures.tsx';

const guide = (step: number | null, extra = {}) => {
  let settings = { ...SETTINGS, setupStep: step, setupCompletedAt: null as string | null };
  return signedIn('Admin', {
    'GET /v1/settings/organisation': () => ({ body: settings }),
    'PUT /v1/settings/organisation': (init: { body?: unknown }) => {
      const sent = JSON.parse(String(init.body)) as { setupStep?: number; setupCompleted?: true };
      settings = {
        ...settings,
        ...(sent.setupStep ? { setupStep: sent.setupStep } : {}),
        ...(sent.setupCompleted ? { setupCompletedAt: '2026-02-01T00:00:00.000Z' } : {}),
      };
      return { body: settings };
    },
    'GET /v1/settings/ai-model': { body: { configured: false, notice: '' } },
    'GET /v1/connector-kinds': { body: { connectorKinds: [] } },
    ...extra,
  });
};

describe('setup guide', () => {
  it('takes an Admin to the guide, resuming at the saved step', async () => {
    const { container } = boot('/items', guide(2));
    expect(await screen.findByText('Step 2 of 4')).toBeTruthy();
    expect(window.location.pathname).toBe('/setup');
    expect(screen.getByRole('heading', { name: 'Choose the AI model' })).toBeTruthy();
    expect(screen.getByRole('form', { name: 'AI model' })).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('skips, goes back and finishes, saving the step each time', async () => {
    const { fetch } = boot('/setup', guide(2));
    await userEvent.click(await screen.findByRole('button', { name: 'Skip' }));
    expect(await screen.findByText('Step 3 of 4')).toBeTruthy();
    expect(bodyOf(fetch, 'PUT /v1/settings/organisation').body).toEqual({ setupStep: 3 });
    expect(screen.getByRole('list', { name: 'Steps' }).textContent).toMatch(
      /Choose the AI model \(skipped\)/,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText('Step 2 of 4')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('Step 4 of 4')).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Invite a person' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(await screen.findByRole('navigation', { name: 'Main' })).toBeTruthy();
    expect(bodyOf(fetch, 'PUT /v1/settings/organisation', 4).body).toEqual({
      setupCompleted: true,
    });
  });

  it('stays on the step and says why when the step cannot be saved', async () => {
    boot(
      '/setup',
      guide(4, { 'PUT /v1/settings/organisation': problem(503, 'dependency-unavailable') }),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Finish' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/not available right now/);
    expect(screen.getByText('Step 4 of 4')).toBeTruthy();
  });

  it('never shows the guide again once finished', async () => {
    boot('/setup', signedIn('Admin'));
    expect(await screen.findByRole('navigation', { name: 'Main' })).toBeTruthy();
    expect(screen.queryByText(/Step \d of 4/)).toBeNull();
  });

  it('creates the first Admin on a self-hosted install, then signs them in', async () => {
    let created = false;
    const { fetch, container } = boot('/', {
      ...guide(null),
      'GET /v1/organisation/public': () => ({ body: { ...PUBLIC_ORG, setupOpen: !created } }),
      'POST /v1/setup': () => {
        created = true;
        return { status: 201, body: {} };
      },
      'POST /api/auth/sign-in/email': { body: { token: 't', user: SESSION.user } },
      'GET /api/auth/get-session': () => ({ body: created ? SESSION : null }),
    });
    expect(await screen.findByText('Step 1 of 4')).toBeTruthy();
    await expectNoAxeViolations(container);
    const form = screen.getByRole('form', { name: 'First Admin' });
    await userEvent.type(within(form).getByLabelText('Your name'), 'Ada Admin');
    await userEvent.type(within(form).getByLabelText('Email'), 'admin@acme.example');
    await userEvent.type(within(form).getByLabelText('Password'), 'short');
    await userEvent.click(within(form).getByRole('button', { name: 'Create Admin' }));
    expect(within(form).getByText('Use at least 12 characters.')).toBeTruthy();
    await userEvent.type(within(form).getByLabelText('Password'), '-long-enough');
    await userEvent.click(within(form).getByRole('button', { name: 'Create Admin' }));
    expect(await screen.findByText('Step 2 of 4')).toBeTruthy();
    expect(bodyOf(fetch, 'POST /v1/setup').body).toEqual({
      name: 'Ada Admin',
      email: 'admin@acme.example',
      password: 'short-long-enough',
    });
  });
});

describe('sign-in', () => {
  const signedOut = (extra = {}) => ({
    'GET /v1/organisation/public': { body: PUBLIC_ORG },
    'GET /api/auth/get-session': { body: null },
    ...extra,
  });

  it('names the organisation and offers Google, Microsoft and email; social returns to the page asked for', async () => {
    const { fetch, container } = boot(
      '/reviews/p1',
      signedOut({
        'POST /api/auth/sign-in/social': {
          body: { url: 'https://accounts.example/x', redirect: false },
        },
      }),
    );
    expect(await screen.findByRole('heading', { name: 'Sign in to Acme' })).toBeTruthy();
    await expectNoAxeViolations(container);
    await userEvent.click(screen.getByRole('button', { name: 'Continue with Microsoft' }));
    await vi.waitFor(() =>
      expect(bodyOf(fetch, 'POST /api/auth/sign-in/social').body).toMatchObject({
        provider: 'microsoft',
        callbackURL: '/reviews/p1',
      }),
    );
  });

  it('says why an email sign-in was refused', async () => {
    let status = 401;
    boot(
      '/',
      signedOut({
        'POST /api/auth/sign-in/email': () => ({
          status,
          body: { code: 'refused', message: 'refused' },
        }),
      }),
    );
    await userEvent.type(await screen.findByLabelText('Email'), 'pat@acme.example');
    await userEvent.type(screen.getByLabelText('Password'), 'wrong-password');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByTestId('signin-error')).textContent).toMatch(
      /Email or password is wrong/,
    );
    status = 429;
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await vi.waitFor(() =>
      expect(screen.getByTestId('signin-error').textContent).toMatch(/blocked for a while/),
    );
  });

  it('offers "Wrong organisation?" on the hosted service', async () => {
    boot(
      '/',
      signedOut({ 'GET /v1/organisation/public': { body: { ...PUBLIC_ORG, hosted: true } } }),
    );
    expect(await screen.findByText(/Wrong organisation\?/)).toBeTruthy();
  });
});
