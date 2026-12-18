/**
 * U16 Notifications → Chat column (BR6.1, BR6.4): a chat switch per kind beside email, on only
 * where chat is switched on for the install.
 */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { bodyOf, problem } from '../fetch-stub.ts';
import { expectNoAxeViolations } from '../setup.ts';
import { boot, signedIn } from '../app/fixtures.tsx';

const prefs = (chatAvailable: boolean) => ({
  body: {
    preferences: [
      { kind: 'item-stale', email: true, chat: true },
      { kind: 'item.unowned', email: true, chat: false },
      { kind: 'chat-app-failing', email: true, chat: true },
    ],
    chatAvailable,
  },
});

describe('notification settings: Chat column', () => {
  it('shows a Chat switch per kind as each was set', async () => {
    const { container } = boot(
      '/account/notifications',
      signedIn('Reader', { 'GET /v1/notification-preferences': prefs(true) }),
    );
    const stale = await screen.findByRole('row', { name: /An item needs review/ });
    const chat = (row: HTMLElement) =>
      within(row).getByRole('checkbox', { name: /^Chat:/ }) as HTMLInputElement;
    expect(chat(stale).checked).toBe(true);
    expect(chat(stale).disabled).toBe(false);
    expect(chat(screen.getByRole('row', { name: /An item has no owner/ })).checked).toBe(false);
    expect(screen.getByRole('row', { name: /chat app needs new keys/i })).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('switches chat for one kind', async () => {
    const { fetch } = boot(
      '/account/notifications',
      signedIn('Reader', {
        'GET /v1/notification-preferences': prefs(true),
        'PUT /v1/notification-preferences': prefs(true),
      }),
    );
    const unowned = await screen.findByRole('row', { name: /An item has no owner/ });
    await userEvent.click(within(unowned).getByRole('checkbox', { name: /^Chat:/ }));
    await vi.waitFor(() =>
      expect(bodyOf(fetch, 'PUT /v1/notification-preferences').body).toEqual({
        preferences: [{ kind: 'item.unowned', chat: true }],
      }),
    );
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it('puts the chat switch back when saving fails', async () => {
    boot(
      '/account/notifications',
      signedIn('Reader', {
        'GET /v1/notification-preferences': prefs(true),
        'PUT /v1/notification-preferences': problem(503, 'dependency-unavailable'),
      }),
    );
    const unowned = await screen.findByRole('row', { name: /An item has no owner/ });
    const chat = within(unowned).getByRole('checkbox', { name: /^Chat:/ }) as HTMLInputElement;
    await userEvent.click(chat);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(chat.checked).toBe(false);
  });

  it('disables the Chat switches and says why when chat is not switched on', async () => {
    const { container } = boot(
      '/account/notifications',
      signedIn('Reader', { 'GET /v1/notification-preferences': prefs(false) }),
    );
    const stale = await screen.findByRole('row', { name: /An item needs review/ });
    expect(
      (within(stale).getByRole('checkbox', { name: /^Chat:/ }) as HTMLInputElement).disabled,
    ).toBe(true);
    expect(screen.getByText(/Chat is not switched on/)).toBeTruthy();
    await expectNoAxeViolations(container);
  });
});
