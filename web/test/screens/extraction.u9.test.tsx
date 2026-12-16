/**
 * U9 plan Step 22: what extraction adds to U19's screens. A proposal's source shows its excerpt
 * (AC1.6.2), an unsure proposal says so, a re-raised one links to the rejection, "Seen in N
 * places" shows on proposal detail and item reads (the source list only when the API sends it),
 * and Settings AI shows extraction's status and the daily cap. Fetch is stubbed at the API only.
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ItemPage } from '../../src/pages/ItemPage.tsx';
import { bodyOf, problem, stubFetch } from '../fetch-stub.ts';
import { expectNoAxeViolations } from '../setup.ts';
import { boot, signedIn } from '../app/fixtures.tsx';

const proposal = (over: Record<string, unknown> = {}) => ({
  proposalId: 'p1',
  kind: 'create',
  itemId: 'i9',
  status: 'open',
  origin: 'extraction',
  reason: 'Found in a connected source document.',
  createdAt: '2026-12-10T10:00:00.000Z',
  proposer: { id: 'sa1', name: 'Extraction' },
  changes: {
    title: 'Refunds need two approvals',
    content: 'Refunds over 500 need two approvals.',
    sources: [
      {
        title: 'Finance handbook',
        url: 'https://docs.example/finance',
        excerpt: 'Any refund over 500 must be approved by two people.',
      },
    ],
  },
  assessment: null,
  decision: null,
  unsure: false,
  reRaisedFrom: null,
  ...over,
});

const detail = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  body: {
    proposal: proposal(over),
    currentVersion: null,
    baseVersion: null,
    parties: [],
    changeRequests: [],
    sightings: { count: 0 },
    ...extra,
  },
  headers: { etag: '"p1:open"' },
});

const openDetail = (over = {}, extra = {}, role = 'Approver') =>
  boot('/reviews/p1', signedIn(role, { 'GET /v1/proposals/p1': detail(over, extra) }));

describe('extracted proposals', () => {
  it('shows each source with its excerpt under the title and link (AC1.6.2)', async () => {
    const { container } = openDetail();
    const sources = await screen.findByTestId('proposal-sources');
    const link = within(sources).getByRole('link', { name: 'Finance handbook' });
    expect(link.getAttribute('href')).toBe('https://docs.example/finance');
    expect(
      within(sources).getByText('Any refund over 500 must be approved by two people.'),
    ).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('marks an unsure proposal and says why', async () => {
    const { container } = openDetail({ unsure: true });
    const mark = await screen.findByTestId('unsure-mark');
    expect(mark.textContent).toContain('Unsure');
    expect(mark.textContent).toMatch(/not sure this is a rule/i);
    await expectNoAxeViolations(container);
  });

  it('shows no unsure mark when the proposal is not unsure', async () => {
    openDetail();
    await screen.findByTestId('proposal-sources');
    expect(screen.queryByTestId('unsure-mark')).toBeNull();
  });

  it('links a re-raised proposal to the earlier rejection', async () => {
    openDetail({ reRaisedFrom: 'p0' });
    const note = await screen.findByTestId('re-raised');
    expect(within(note).getByRole('link').getAttribute('href')).toBe('/reviews/p0');
  });

  it('shows "Seen in N places" with the sources only when the API sends them', async () => {
    const { container } = openDetail(
      {},
      {
        sightings: {
          count: 2,
          sources: [
            {
              title: 'Wiki',
              url: null,
              excerpt: 'Two people approve refunds.',
              seenAt: '2026-12-10T10:00:00.000Z',
            },
            {
              title: 'Slack',
              url: 'https://chat.example/1',
              excerpt: null,
              seenAt: '2026-12-11T10:00:00.000Z',
            },
          ],
        },
      },
    );
    const seen = await screen.findByTestId('seen-in');
    expect(seen.textContent).toContain('Seen in 2 places');
    expect(within(seen).getByText('Two people approve refunds.')).toBeTruthy();
    expect(within(seen).getByRole('link', { name: 'Slack' })).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('shows the count alone when the sources are not sent', async () => {
    openDetail({}, { sightings: { count: 3 } }, 'Contributor');
    const seen = await screen.findByTestId('seen-in');
    expect(seen.textContent).toContain('Seen in 3 places');
    expect(within(seen).queryAllByRole('listitem')).toHaveLength(0);
  });

  it('marks unsure proposals in the review list', async () => {
    boot(
      '/reviews',
      signedIn('Approver', {
        'GET /v1/proposals': {
          body: { proposals: [proposal({ unsure: true })], nextCursor: null },
        },
      }),
    );
    const list = await screen.findByTestId('proposal-list');
    expect(list.textContent).toContain('Unsure');
  });
});

describe('item reads', () => {
  const ITEM = {
    itemId: 'i1',
    type: 'process',
    status: 'active',
    title: 'Refunds',
    content: 'Two approvals.',
    why: null,
    owners: [],
    sources: [],
    lastReviewedAt: null,
    version: { versionId: 'v1', versionNumber: 1 },
    links: { outgoing: [], incoming: [] },
    history: [],
    openProposals: [],
    closedProposals: [],
  };

  it('shows "Seen in N places" and the sources when sent', async () => {
    stubFetch({
      'GET /v1/items/i1': {
        body: {
          ...ITEM,
          placesSeen: 1,
          sightings: [
            {
              title: 'Wiki',
              url: 'https://wiki.example/r',
              excerpt: 'Two people approve.',
              seenAt: '2026-12-10T10:00:00.000Z',
            },
          ],
        },
      },
    });
    const { container } = render(<ItemPage itemId="i1" />);
    const seen = await screen.findByTestId('seen-in');
    expect(seen.textContent).toContain('Seen in 1 place');
    expect(seen.textContent).not.toContain('1 places');
    expect(within(seen).getByRole('link', { name: 'Wiki' })).toBeTruthy();
    expect(within(seen).getByText('Two people approve.')).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('shows the count alone for other readers, and nothing when never seen', async () => {
    stubFetch({ 'GET /v1/items/i1': { body: { ...ITEM, placesSeen: 4 } } });
    const first = render(<ItemPage itemId="i1" />);
    expect((await screen.findByTestId('seen-in')).textContent).toContain('Seen in 4 places');
    expect(within(screen.getByTestId('seen-in')).queryAllByRole('listitem')).toHaveLength(0);
    first.unmount();
    stubFetch({ 'GET /v1/items/i1': { body: { ...ITEM, placesSeen: 0 } } });
    render(<ItemPage itemId="i1" />);
    await screen.findByTestId('item-title');
    expect(screen.queryByTestId('seen-in')).toBeNull();
  });
});

describe('Settings AI: extraction', () => {
  const STATUS = {
    waiting: [
      { reason: 'not-configured', count: 3 },
      { reason: 'cap', count: 1 },
    ],
    oldestWaitingSince: '2026-12-13T08:00:00.000Z',
    waitingOverDay: true,
    backfillLeft: 12,
    passagesToday: 340,
    dailyPassageCap: 2000,
  };
  const admin = (extra = {}) =>
    signedIn('Admin', {
      'GET /v1/connections': { body: { connections: [], banner: [] } },
      'GET /v1/connector-kinds': { body: { connectorKinds: [] } },
      'GET /v1/settings/ai-model': { body: { configured: false, notice: 'Not set up' } },
      'GET /v1/settings/ai/extraction-status': { body: STATUS },
      ...extra,
    });
  const openAi = async () => {
    await userEvent.click(await screen.findByRole('tab', { name: 'AI model' }));
    return screen.findByTestId('extraction-status');
  };

  it('shows waiting runs, the oldest wait, backfill left, today and the cap, with the banner past a day', async () => {
    const { container } = boot('/settings', admin());
    const panel = await openAi();
    expect(await within(panel).findByText(/4 waiting/)).toBeTruthy();
    expect(panel.textContent).toMatch(/no AI model set up: 3/i);
    expect(panel.textContent).toMatch(/daily limit reached: 1/i);
    expect(panel.textContent).toContain('12 documents left from first syncs');
    expect(panel.textContent).toContain('340 of 2000 passages read today');
    expect(within(panel).getByRole('alert').textContent).toMatch(/waiting for more than a day/i);
    await expectNoAxeViolations(container);
  });

  it('shows no banner when nothing has waited a day', async () => {
    boot(
      '/settings',
      admin({
        'GET /v1/settings/ai/extraction-status': {
          body: { ...STATUS, waiting: [], oldestWaitingSince: null, waitingOverDay: false },
        },
      }),
    );
    const panel = await openAi();
    expect(await within(panel).findByText(/Nothing is waiting/)).toBeTruthy();
    expect(within(panel).queryByRole('alert')).toBeNull();
  });

  it('lets an Admin change the cap between 0 and 100,000', async () => {
    const { fetch } = boot(
      '/settings',
      admin({
        'PUT /v1/settings/ai/extraction': { body: { dailyPassageCap: 500 } },
      }),
    );
    const panel = await openAi();
    const input = (await within(panel).findByLabelText('Daily passage limit')) as HTMLInputElement;
    expect(input.value).toBe('2000');
    await userEvent.clear(input);
    await userEvent.type(input, '100001');
    await userEvent.click(within(panel).getByRole('button', { name: 'Save limit' }));
    expect(await within(panel).findByText('Enter a whole number from 0 to 100,000.')).toBeTruthy();
    expect(
      fetch.mock.calls.some(
        ([u, i]) => String(u).includes('/ai/extraction') && i?.method === 'PUT',
      ),
    ).toBe(false);
    await userEvent.clear(input);
    await userEvent.type(input, '500');
    await userEvent.click(within(panel).getByRole('button', { name: 'Save limit' }));
    expect(await within(panel).findByText('Saved.')).toBeTruthy();
    expect(bodyOf(fetch, 'PUT /v1/settings/ai/extraction').body).toEqual({ dailyPassageCap: 500 });
  });

  it('shows a refusal from the API', async () => {
    boot(
      '/settings',
      admin({
        'PUT /v1/settings/ai/extraction': problem(422, 'validation-failed', [
          { field: 'dailyPassageCap', message: 'Not valid.' },
        ]),
      }),
    );
    const panel = await openAi();
    await userEvent.click(await within(panel).findByRole('button', { name: 'Save limit' }));
    expect(await within(panel).findByText('Not valid.')).toBeTruthy();
    expect(within(panel).queryByText('Saved.')).toBeNull();
  });
});
