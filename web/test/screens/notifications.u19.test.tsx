/**
 * 17e Notification settings (S11; WF6): kinds against channels; the web app is always on; email
 * is switched per kind; chat follows the chat app's own settings.
 */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { bodyOf, problem } from '../fetch-stub.ts';
import { expectNoAxeViolations } from '../setup.ts';
import { boot, signedIn } from '../app/fixtures.tsx';

const PREFS = {
  body: {
    preferences: [
      { kind: 'item-stale', email: true },
      { kind: 'item.unowned', email: false },
      { kind: 'support-session-opened', email: true },
      { kind: 'connection-failed', email: true },
      { kind: 'connection-recovered', email: true },
      { kind: 'upload-unreadable', email: true },
    ],
  },
};

describe('notification settings', () => {
  it('shows every kind with web always on and email as each was set', async () => {
    const { container } = boot(
      '/account/notifications',
      signedIn('Reader', { 'GET /v1/notification-preferences': PREFS }),
    );
    const row = await screen.findByRole('row', { name: /An item needs review/ });
    const web = within(row).getByRole('checkbox', { name: /Web app/ }) as HTMLInputElement;
    expect(web.checked).toBe(true);
    expect(web.disabled).toBe(true);
    expect((within(row).getByRole('checkbox', { name: /Email/ }) as HTMLInputElement).checked).toBe(
      true,
    );
    const unowned = screen.getByRole('row', { name: /An item has no owner/ });
    expect(
      (within(unowned).getByRole('checkbox', { name: /Email/ }) as HTMLInputElement).checked,
    ).toBe(false);
    expect(screen.getByText("Chat notifications follow your chat app's settings.")).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('switches email for one kind', async () => {
    const { fetch } = boot(
      '/account/notifications',
      signedIn('Reader', {
        'GET /v1/notification-preferences': PREFS,
        'PUT /v1/notification-preferences': { body: PREFS.body },
      }),
    );
    const unowned = await screen.findByRole('row', { name: /An item has no owner/ });
    await userEvent.click(within(unowned).getByRole('checkbox', { name: /Email/ }));
    await vi.waitFor(() =>
      expect(bodyOf(fetch, 'PUT /v1/notification-preferences').body).toEqual({
        preferences: [{ kind: 'item.unowned', email: true }],
      }),
    );
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it('puts the switch back when saving fails', async () => {
    boot(
      '/account/notifications',
      signedIn('Reader', {
        'GET /v1/notification-preferences': PREFS,
        'PUT /v1/notification-preferences': problem(503, 'dependency-unavailable'),
      }),
    );
    const unowned = await screen.findByRole('row', { name: /An item has no owner/ });
    const email = within(unowned).getByRole('checkbox', { name: /Email/ }) as HTMLInputElement;
    await userEvent.click(email);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(email.checked).toBe(false);
  });
});
