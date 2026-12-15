/**
 * 17b Editor (S5; WF4): type fields, owner picker, mentions, suggested links, impact preview
 * (3 s, changed input only, Retry-After), draft autosave (2 s, `proposalId` when revising),
 * validation with focus on the first error, leave confirmation, submit in every mode.
 */
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bodyOf, problem } from '../fetch-stub.ts';
import { expectNoAxeViolations } from '../setup.ts';
import { boot, signedIn } from '../app/fixtures.tsx';

const TYPES = {
  body: {
    itemTypes: [
      {
        typeKey: 'process',
        version: 1,
        name: 'Process',
        builtIn: true,
        status: 'active',
        fields: [],
      },
      {
        typeKey: 'business-rule-or-policy',
        version: 1,
        name: 'Rule or policy',
        builtIn: true,
        status: 'active',
        fields: [{ key: 'scope', label: 'Scope', kind: 'text', required: true }],
      },
    ],
  },
};
const ITEM = {
  itemId: 'i1',
  type: 'process',
  title: 'Fire drill',
  content: 'Old steps',
  why: 'Safety',
  owners: [{ kind: 'user', refId: 'u7', name: 'Olu Owner' }],
  typeFields: {},
  reviewPeriodDays: null,
  sources: [],
  links: { outgoing: [], incoming: [] },
  version: { versionId: 'v1', versionNumber: 1 },
};
const ASSESSMENT = {
  status: 'complete',
  riskLevel: 'medium',
  reasons: ['Touches a process'],
  directlyAffected: ['i2', 'i3'],
  oneLinkFurther: [],
  contradictions: [],
  assessedAt: '2026-01-01T00:00:00.000Z',
};

const editorRoutes = (extra = {}) =>
  signedIn('Contributor', {
    'GET /v1/item-types': TYPES,
    'GET /v1/items/i1': { body: ITEM },
    'POST /v1/drafts': { status: 201, body: { draftId: 'd1' } },
    'PUT /v1/drafts/d1': { body: { draftId: 'd1' } },
    'POST /v1/assessments': { body: ASSESSMENT },
    ...extra,
  });

const count = (fetch: ReturnType<typeof boot>['fetch'], method: string, path: string) =>
  fetch.mock.calls.filter(
    ([input, init]) =>
      new URL(String(input), 'http://acme.localhost').pathname === path &&
      (init?.method ?? 'GET').toUpperCase() === method,
  ).length;

let user: ReturnType<typeof userEvent.setup>;
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
});
afterEach(() => {
  vi.useRealTimers();
});
const pause = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** The shell's Reviews link (the narrow menu repeats it). */
const reviewsLink = () => screen.getAllByRole('link', { name: 'Reviews' })[0] as HTMLElement;

describe('who can edit', () => {
  it('tells a Reader they can read but not propose', async () => {
    const { container } = boot('/items/new', signedIn('Reader', { 'GET /v1/item-types': TYPES }));
    expect(await screen.findByText('You can read but not propose changes.')).toBeTruthy();
    expect(screen.queryByLabelText('Title')).toBeNull();
    await expectNoAxeViolations(container);
  });
});

describe('new item', () => {
  it("shows the chosen type's own fields", async () => {
    const { container } = boot('/items/new', editorRoutes());
    const type = await screen.findByLabelText('Type');
    expect(screen.queryByLabelText(/Scope/)).toBeNull();
    await user.selectOptions(type, 'business-rule-or-policy');
    expect(screen.getByLabelText(/Scope/)).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('saves a draft 2 s after typing pauses, then updates it', async () => {
    const { fetch } = boot('/items/new', editorRoutes());
    await user.type(await screen.findByLabelText('Title'), 'Visitor sign-in');
    await pause(1900);
    expect(count(fetch, 'POST', '/v1/drafts')).toBe(0);
    await pause(200);
    await vi.waitFor(() => expect(count(fetch, 'POST', '/v1/drafts')).toBe(1));
    const first = bodyOf(fetch, 'POST /v1/drafts').body;
    expect(first.kind).toBe('create');
    expect(first.changes.title).toBe('Visitor sign-in');
    expect(await screen.findByText(/^Draft saved \d\d:\d\d$/)).toBeTruthy();
    await user.type(screen.getByLabelText('Title'), ' desk');
    await pause(2100);
    await vi.waitFor(() => expect(count(fetch, 'PUT', '/v1/drafts/d1')).toBe(1));
    expect(bodyOf(fetch, 'PUT /v1/drafts/d1').body.changes.title).toBe('Visitor sign-in desk');
  });

  it('says "Not saved yet" when a save fails, and tries again on the next pause', async () => {
    let fail = true;
    const { fetch } = boot(
      '/items/new',
      editorRoutes({
        'POST /v1/drafts': () =>
          fail ? problem(500, 'internal') : { status: 201, body: { draftId: 'd1' } },
      }),
    );
    await user.type(await screen.findByLabelText('Title'), 'Visitor');
    await pause(2100);
    expect(await screen.findByText('Not saved yet')).toBeTruthy();
    fail = false;
    await user.type(screen.getByLabelText('Title'), 's');
    await pause(2100);
    expect(await screen.findByText(/^Draft saved/)).toBeTruthy();
    expect(count(fetch, 'POST', '/v1/drafts')).toBe(2);
  });

  it('previews the impact 3 s after a pause, only when the title, content, type or links changed', async () => {
    const { fetch } = boot('/items/new', editorRoutes());
    await user.selectOptions(await screen.findByLabelText('Type'), 'process');
    await user.type(screen.getByLabelText('Title'), 'Visitor sign-in');
    await pause(3100);
    const preview = await screen.findByTestId('impact-preview');
    await vi.waitFor(() => expect(preview.textContent).toMatch(/Risk MEDIUM.*2 items affected/));
    expect(bodyOf(fetch, 'POST /v1/assessments').body).toEqual({
      changes: [
        { action: 'create', typeKey: 'process', title: 'Visitor sign-in', content: '', links: [] },
      ],
    });
    // Suggested links come from the affected items, as checkboxes.
    const suggested = screen.getByRole('group', { name: 'Suggested links' });
    expect(within(suggested).getAllByRole('checkbox')).toHaveLength(2);
    // The review period is not an input of the assessment.
    await user.type(screen.getByLabelText(/Review every/), '30');
    await pause(3100);
    expect(count(fetch, 'POST', '/v1/assessments')).toBe(1);
    // Ticking a suggested link changes the links, so it is assessed again.
    await user.click(within(suggested).getByRole('checkbox', { name: 'i2' }));
    await pause(3100);
    await vi.waitFor(() => expect(count(fetch, 'POST', '/v1/assessments')).toBe(2));
    expect(bodyOf(fetch, 'POST /v1/assessments', 1).body.changes[0].links).toEqual(['i2']);
  });

  it('keeps the last preview, marked out of date, until Retry-After passes', async () => {
    let limited = false;
    const { fetch } = boot(
      '/items/new',
      editorRoutes({
        'POST /v1/assessments': () =>
          limited
            ? { ...problem(429, 'rate-limited'), headers: { 'retry-after': '15' } }
            : { body: ASSESSMENT },
      }),
    );
    await user.selectOptions(await screen.findByLabelText('Type'), 'process');
    await user.type(screen.getByLabelText('Title'), 'Visitor');
    await pause(3100);
    await screen.findByText(/2 items affected/);
    limited = true;
    await user.type(screen.getByLabelText('Title'), 's');
    await pause(3100);
    expect(await screen.findByText('May be out of date')).toBeTruthy();
    expect(screen.getByTestId('impact-preview').textContent).toMatch(/2 items affected/);
    await user.type(screen.getByLabelText('Title'), '!');
    await pause(3100);
    expect(count(fetch, 'POST', '/v1/assessments')).toBe(2);
    limited = false;
    await pause(15_000);
    await vi.waitFor(() => expect(count(fetch, 'POST', '/v1/assessments')).toBe(3));
  });

  it('says the preview is unavailable when it fails, and editing carries on', async () => {
    boot(
      '/items/new',
      editorRoutes({ 'POST /v1/assessments': problem(503, 'dependency-unavailable') }),
    );
    await user.selectOptions(await screen.findByLabelText('Type'), 'process');
    await user.type(screen.getByLabelText('Title'), 'Visitor');
    await pause(3100);
    expect(await screen.findByText('Impact preview unavailable')).toBeTruthy();
    expect((screen.getByLabelText('Title') as HTMLInputElement).disabled).toBe(false);
  });

  it('names missing fields under each one and moves focus to the first', async () => {
    const { fetch, container } = boot('/items/new', editorRoutes());
    await user.click(await screen.findByRole('button', { name: 'Submit for review' }));
    expect(screen.getByText('Enter a title of 1 to 200 characters.')).toBeTruthy();
    expect(screen.getByText('Choose a type.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('Title'));
    expect(count(fetch, 'POST', '/v1/drafts')).toBe(0);
    await expectNoAxeViolations(container);
  });

  it('refuses a review period outside 1 to 3650 days', async () => {
    boot('/items/new', editorRoutes());
    await user.type(await screen.findByLabelText(/Review every/), '9999');
    await user.click(screen.getByRole('button', { name: 'Submit for review' }));
    expect(
      screen.getByText('Use a whole number of days from 1 to 3650, or leave it empty.'),
    ).toBeTruthy();
  });

  it('submits the draft and opens the new proposal', async () => {
    const { fetch } = boot(
      '/items/new',
      editorRoutes({
        'POST /v1/drafts/d1/submission': { status: 201, body: { proposalId: 'p9' } },
        'GET /v1/proposals/p9': problem(404, 'not-found'),
      }),
    );
    await user.selectOptions(await screen.findByLabelText('Type'), 'process');
    await user.type(screen.getByLabelText('Title'), 'Visitor sign-in');
    await user.click(screen.getByRole('button', { name: 'Submit for review' }));
    await vi.waitFor(() => expect(window.location.pathname).toBe('/reviews/p9'));
    expect(await screen.findByText(/Nothing is live until it is approved/)).toBeTruthy();
    const sent = bodyOf(fetch, 'POST /v1/drafts/d1/submission');
    expect(sent.headers.get('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(bodyOf(fetch, 'POST /v1/drafts').body.changes).toMatchObject({
      title: 'Visitor sign-in',
      type: 'process',
    });
  });

  it("shows the server's refusal and keeps the draft", async () => {
    boot(
      '/items/new',
      editorRoutes({
        'POST /v1/drafts/d1/submission': problem(422, 'validation-failed', [
          { field: 'changes.owners', message: 'A Reader cannot own an item.' },
        ]),
      }),
    );
    await user.selectOptions(await screen.findByLabelText('Type'), 'process');
    await user.type(screen.getByLabelText('Title'), 'Visitor sign-in');
    await user.click(screen.getByRole('button', { name: 'Submit for review' }));
    expect(await screen.findByText('A Reader cannot own an item.')).toBeTruthy();
    expect(window.location.pathname).toBe('/items/new');
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Visitor sign-in');
  });
});

describe('owner picker', () => {
  it('searches the directory and will not pick a Reader', async () => {
    const { fetch } = boot(
      '/items/new',
      editorRoutes({
        'GET /v1/directory': {
          body: {
            entries: [
              { kind: 'person', id: 'u7', name: 'Olu Owner', canOwn: true },
              { kind: 'person', id: 'u8', name: 'Ola Reader', canOwn: false },
            ],
          },
        },
      }),
    );
    expect(await screen.findByText('Will be unowned')).toBeTruthy();
    await user.type(screen.getByRole('combobox', { name: 'Owner' }), 'Ol');
    await pause(400);
    const list = await screen.findByRole('listbox');
    const reader = within(list).getByRole('option', { name: /Ola Reader/ });
    expect(reader.getAttribute('aria-disabled')).toBe('true');
    expect(reader.textContent).toMatch(/Readers cannot own items/);
    await user.click(reader);
    expect(screen.queryByText(/Owner: Ola Reader/)).toBeNull();
    await user.click(within(list).getByRole('option', { name: /Olu Owner/ }));
    expect(screen.getByText('Owner: Olu Owner')).toBeTruthy();
    expect(screen.queryByText('Will be unowned')).toBeNull();
    const asked = fetch.mock.calls
      .map(([i]) => new URL(String(i), 'http://acme.localhost'))
      .find((u) => u.pathname === '/v1/directory');
    expect(asked?.searchParams.get('q')).toBe('Ol');
    await pause(2100);
    await vi.waitFor(() =>
      expect(bodyOf(fetch, 'POST /v1/drafts').body.changes.owners).toEqual([
        { kind: 'user', ref_id: 'u7' },
      ]),
    );
  });
});

describe('changing an item', () => {
  it('starts from the current version and needs a Why', async () => {
    const { fetch } = boot('/items/i1/edit', editorRoutes());
    expect(((await screen.findByLabelText('Title')) as HTMLInputElement).value).toBe('Fire drill');
    expect(screen.getByText('Owner: Olu Owner')).toBeTruthy();
    await user.clear(screen.getByLabelText(/Why/));
    await user.click(screen.getByRole('button', { name: 'Submit for review' }));
    expect(screen.getByText('Say why this change is needed.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText(/Why/));
    await user.type(screen.getByLabelText(/Why/), 'New muster point');
    await pause(2100);
    await vi.waitFor(() => expect(count(fetch, 'POST', '/v1/drafts')).toBe(1));
    expect(bodyOf(fetch, 'POST /v1/drafts').body).toMatchObject({
      kind: 'change',
      itemId: 'i1',
      reason: 'New muster point',
    });
  });
});

describe('revising a proposal', () => {
  it('carries the proposal id in the draft and starts from the proposed change', async () => {
    const { fetch } = boot(
      '/items/i1/edit?revise=p1',
      editorRoutes({
        'GET /v1/proposals/p1': {
          body: {
            proposal: {
              proposalId: 'p1',
              kind: 'change',
              itemId: 'i1',
              status: 'changes-requested',
              origin: 'person',
              reason: 'Shorter',
              proposer: { id: 'u1', name: 'Ada Admin' },
              createdAt: '2026-01-01T00:00:00.000Z',
              changes: { title: 'Fire drill (short)' },
              assessment: null,
              decision: null,
            },
            currentVersion: null,
            baseVersion: null,
          },
        },
        'POST /v1/drafts/d1/submission': { body: { proposalId: 'p1' } },
        'GET /v1/proposals': { body: { proposals: [], nextCursor: null } },
      }),
    );
    expect(((await screen.findByLabelText('Title')) as HTMLInputElement).value).toBe(
      'Fire drill (short)',
    );
    expect(screen.getByRole('heading', { name: /Revise/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Submit for review' }));
    await vi.waitFor(() => expect(window.location.pathname).toBe('/reviews/p1'));
    expect(bodyOf(fetch, 'POST /v1/drafts').body).toMatchObject({
      kind: 'change',
      itemId: 'i1',
      proposalId: 'p1',
    });
  });
});

describe('reopening a draft', () => {
  it('starts from the saved draft and keeps updating it', async () => {
    const { fetch } = boot(
      '/items/new?draft=d1',
      editorRoutes({
        'GET /v1/drafts/d1': {
          body: {
            draftId: 'd1',
            kind: 'create',
            itemId: null,
            proposalId: null,
            reason: null,
            changes: { title: 'Half done', type: 'process', content: 'Step one' },
          },
        },
      }),
    );
    expect(((await screen.findByLabelText('Title')) as HTMLInputElement).value).toBe('Half done');
    expect(screen.getByRole('textbox', { name: 'Content' }).textContent).toBe('Step one');
    await user.type(screen.getByLabelText('Title'), '!');
    await pause(2100);
    await vi.waitFor(() => expect(count(fetch, 'PUT', '/v1/drafts/d1')).toBe(1));
    expect(count(fetch, 'POST', '/v1/drafts')).toBe(0);
  });
});

describe('leaving', () => {
  it('asks before leaving while a change is not saved', async () => {
    boot('/items/new', editorRoutes({ 'POST /v1/drafts': problem(500, 'internal') }));
    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    await screen.findByLabelText('Title');
    expect(leave()).toBe(false);
    await user.type(screen.getByLabelText('Title'), 'Visitor');
    expect(leave()).toBe(true);
    await pause(2100);
    await screen.findByText('Not saved yet');
    expect(leave()).toBe(true);
  });

  it('asks before moving to another screen inside the app, and stays on Cancel', async () => {
    boot('/items/new', editorRoutes({ 'POST /v1/drafts': problem(500, 'internal') }));
    await user.type(await screen.findByLabelText('Title'), 'Visitor');
    await user.click(reviewsLink());
    const dialog = await screen.findByRole('alertdialog', { name: 'Leave without saving?' });
    await expectNoAxeViolations(dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(window.location.pathname).toBe('/items/new');
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Visitor');
  });

  it('moves on when the person confirms leaving', async () => {
    boot(
      '/items/new',
      editorRoutes({
        'POST /v1/drafts': problem(500, 'internal'),
        'GET /v1/proposals': { body: { proposals: [], nextCursor: null } },
      }),
    );
    await user.type(await screen.findByLabelText('Title'), 'Visitor');
    await user.click(reviewsLink());
    const dialog = await screen.findByRole('alertdialog', { name: 'Leave without saving?' });
    await user.click(within(dialog).getByRole('button', { name: 'Leave' }));
    await vi.waitFor(() => expect(window.location.pathname).toBe('/reviews'));
  });

  it('does not ask once everything is saved', async () => {
    boot(
      '/items/new',
      editorRoutes({ 'GET /v1/proposals': { body: { proposals: [], nextCursor: null } } }),
    );
    await user.type(await screen.findByLabelText('Title'), 'Visitor');
    await pause(2100);
    await screen.findByText(/^Draft saved/);
    await user.click(reviewsLink());
    await vi.waitFor(() => expect(window.location.pathname).toBe('/reviews'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('tries a failed draft save again without new typing', async () => {
    let calls = 0;
    const { fetch } = boot(
      '/items/new',
      editorRoutes({
        'POST /v1/drafts': () =>
          ++calls === 1 ? problem(503, 'internal') : { status: 201, body: { draftId: 'd1' } },
      }),
    );
    await user.type(await screen.findByLabelText('Title'), 'Visitor');
    await pause(2100);
    await screen.findByText('Not saved yet');
    await pause(5100);
    await screen.findByText(/^Draft saved/);
    expect(count(fetch, 'POST', '/v1/drafts')).toBe(2);
  });
});

describe('mentions', () => {
  it('typing @ lists matching items, and choosing one inserts it and adds a link', async () => {
    const { fetch } = boot(
      '/items/new',
      editorRoutes({
        'GET /v1/query/search': {
          body: { results: [{ itemId: 'i5', type: 'system', title: 'Badge system' }] },
        },
      }),
    );
    await user.selectOptions(await screen.findByLabelText('Type'), 'process');
    await user.type(screen.getByLabelText('Title'), 'Visitor');
    const content = screen.getByRole('textbox', { name: 'Content' });
    await user.click(content);
    await user.keyboard('Uses @Bad');
    await pause(400);
    const option = await screen.findByRole('option', { name: 'Badge system' });
    await user.click(option);
    expect(content.textContent).toContain('@Badge system');
    await pause(2100);
    await vi.waitFor(() => expect(count(fetch, 'POST', '/v1/drafts')).toBeGreaterThan(0));
    const last = bodyOf(fetch, 'POST /v1/drafts').body;
    expect(last.changes.addLinks).toEqual([{ toItemId: 'i5', linkType: 'relates-to' }]);
  });
});
