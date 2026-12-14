import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { problem } from '../fetch-stub.ts';
import { expectNoAxeViolations, stubMatchMedia } from '../setup.ts';
import { boot, PUBLIC_ORG, SETTINGS, signedIn } from './fixtures.tsx';

const ITEM = {
  itemId: 'i1',
  type: 'process',
  title: 'Routed item',
  content: 'c',
  why: null,
  owners: [],
  sources: [],
  lastReviewedAt: null,
  version: { versionNumber: 1 },
  links: { outgoing: [], incoming: [] },
  history: [],
  openProposals: [],
  closedProposals: [],
};

/** FD screens: path routes, and U1's shared hash links still land. */
describe('routes', () => {
  it.each([
    ['/#/items/i1', '/items/i1'],
    ['/#/proposals/p1', '/reviews/p1'],
    ['/#/signin', '/sign-in'],
  ])('redirects the old link %s to %s', async (from, to) => {
    boot(from, {
      ...signedIn('Admin', {
        'GET /v1/items/i1': { body: ITEM },
        'GET /v1/proposals/p1': problem(404, 'not-found'),
      }),
    });
    await vi.waitFor(() => expect(window.location.pathname).toBe(to));
    expect(window.location.hash).toBe('');
  });

  it('renders the item page at its path', async () => {
    const { container } = boot(
      '/items/i1',
      signedIn('Admin', { 'GET /v1/items/i1': { body: ITEM } }),
    );
    expect((await screen.findByTestId('item-title')).textContent).toContain('Routed item');
    await expectNoAxeViolations(container);
  });
});

/** WF1: the start-up order. */
describe('start-up', () => {
  it('shows sign-up at the bare service address', async () => {
    const { container } = boot('/', {
      'GET /v1/organisation/public': problem(404, 'not-found'),
      'GET /v1/signup': { body: { serviceAddress: 'example.com' } },
    });
    expect(await screen.findByRole('heading', { name: /create your organisation/i })).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('says when there is no organisation at this address', async () => {
    const { container } = boot('/', {
      'GET /v1/organisation/public': problem(404, 'not-found'),
      'GET /v1/signup': problem(404, 'not-found'),
    });
    expect(await screen.findByText(/there is no organisation at this address/i)).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('shows the suspended notice instead of sign-in', async () => {
    const { container } = boot('/', {
      'GET /v1/organisation/public': problem(403, 'organisation-suspended'),
    });
    expect(await screen.findByRole('heading', { name: /suspended/i })).toBeTruthy();
    expect(screen.getByText(/knowledge is kept unchanged/i)).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('opens first-run setup at step 1 while it is open, with no session', async () => {
    const { container } = boot('/', {
      'GET /v1/organisation/public': { body: { ...PUBLIC_ORG, setupOpen: true } },
    });
    expect(await screen.findByRole('heading', { name: /create the first admin/i })).toBeTruthy();
    expect(screen.getByText(/step 1 of 4/i)).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('shows sign-in naming the organisation, keeping the path asked for', async () => {
    const { container } = boot('/reviews', {
      'GET /v1/organisation/public': { body: PUBLIC_ORG },
      'GET /api/auth/get-session': { body: null },
    });
    expect(await screen.findByRole('heading', { name: /sign in to acme/i })).toBeTruthy();
    expect(window.location.pathname).toBe('/reviews');
    expect(screen.queryByText(/wrong organisation/i)).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('takes an Admin to the setup guide at the step they left until it is finished', async () => {
    boot(
      '/items',
      signedIn('Admin', {
        'GET /v1/settings/organisation': {
          body: { ...SETTINGS, setupStep: 3, setupCompletedAt: null },
        },
      }),
    );
    expect(await screen.findByText(/step 3 of 4/i)).toBeTruthy();
    expect(window.location.pathname).toBe('/setup');
  });
});

/** US3.10: the shell. */
describe('shell', () => {
  it('shows Settings to Admins only', async () => {
    const admin = boot('/items', signedIn('Admin'));
    const nav = await screen.findByRole('navigation', { name: /main/i });
    expect(within(nav).getByRole('link', { name: 'Settings' })).toBeTruthy();
    await expectNoAxeViolations(admin.container);
    admin.unmount();
    boot('/items', signedIn('Contributor'));
    const memberNav = await screen.findByRole('navigation', { name: /main/i });
    expect(within(memberNav).queryByRole('link', { name: 'Settings' })).toBeNull();
    expect(within(memberNav).getByRole('link', { name: 'Reviews' })).toBeTruthy();
  });

  it('offers "Skip to content" as the first link, pointing at the main area', async () => {
    boot('/items', signedIn('Contributor'));
    const skip = await screen.findByRole('link', { name: 'Skip to content' });
    expect(document.querySelector('a, button')).toBe(skip);
    expect(document.getElementById(skip.getAttribute('href')!.slice(1))?.tagName).toBe('MAIN');
  });

  it('collapses the navigation into a menu button below 768 px', async () => {
    stubMatchMedia(true);
    const { container } = boot('/items', signedIn('Admin'));
    const menu = await screen.findByRole('button', { name: /menu/i });
    expect(screen.queryByRole('navigation', { name: /main/i })).toBeNull();
    await expectNoAxeViolations(container);
    await userEvent.click(menu);
    expect(await screen.findByRole('navigation', { name: /main/i })).toBeTruthy();
    // While the panel is open the page behind it is hidden from assistive technology.
    await expectNoAxeViolations(screen.getByRole('dialog'));
  });
});

/** NFR6.3: the theme follows the device; the switch stores only `ce.theme`. */
describe('theme', () => {
  it('follows the device, and a manual choice is the only thing stored', async () => {
    stubMatchMedia(true);
    boot('/items', signedIn('Admin'));
    const themeButton = await screen.findByRole('button', { name: /theme/i });
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    await userEvent.click(themeButton);
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /light/i }));
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(Object.keys(window.localStorage)).toEqual(['ce.theme']);
    expect(window.localStorage.getItem('ce.theme')).toBe('light');
  });
});

/** The API client's shared answers (WF2 step 4, WF9, NFR10.1). */
describe('api answers', () => {
  it('keeps the screen when the session ends, opens sign-in in a new tab and repeats the request once', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    // Signed in at start-up; signed out once the request is refused, until signed in again.
    let session: unknown = SESSION_AGAIN;
    let reviews = 0;
    const { container } = boot(
      '/reviews',
      signedIn('Admin', {
        'GET /api/auth/get-session': () => ({ body: reviews === 0 ? SESSION_AGAIN : session }),
        'GET /v1/proposals': () => {
          reviews += 1;
          return reviews === 1
            ? problem(401, 'unauthenticated')
            : { body: { proposals: [], nextCursor: null } };
        },
      }),
    );
    session = null;
    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toMatch(/your session ended/i);
    await expectNoAxeViolations(container);
    await userEvent.click(within(banner).getByRole('button', { name: /sign in again/i }));
    expect(open).toHaveBeenCalledWith('/sign-in?close=1', '_blank');
    await act(async () => void window.dispatchEvent(new Event('focus')));
    expect(screen.getByRole('alert')).toBeTruthy();
    session = SESSION_AGAIN;
    await act(async () => void window.dispatchEvent(new Event('focus')));
    expect(await screen.findByText(/nothing waiting for you/i)).toBeTruthy();
    expect(reviews).toBe(2);
    expect(screen.queryByText(/your session ended/i)).toBeNull();
  });

  it('shows the suspended notice when a request is refused as suspended', async () => {
    boot(
      '/reviews',
      signedIn('Admin', { 'GET /v1/proposals': problem(403, 'organisation-suspended') }),
    );
    expect(await screen.findByRole('heading', { name: /suspended/i })).toBeTruthy();
  });

  it('says "Try again shortly" for the rate limit', async () => {
    boot('/reviews', signedIn('Admin', { 'GET /v1/proposals': problem(429, 'rate-limited') }));
    expect(await screen.findByText(/try again shortly/i)).toBeTruthy();
  });
});

/** A valid session (before the refusal, and after signing in again). */
const SESSION_AGAIN = {
  session: { id: 's2', userId: 'u1', expiresAt: '2099-01-01T00:00:00.000Z' },
  user: { id: 'u1', email: 'admin@acme.example', name: 'Ada Admin' },
};
