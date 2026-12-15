/**
 * 17c Uploads (US1.4, US1.5; WF5 Uploads): from the shell for Contributors and above; the upload
 * shows processing, then current or unreadable with the reason. Readers are not offered it.
 */
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { problem } from '../fetch-stub.ts';
import { expectNoAxeViolations } from '../setup.ts';
import { boot, signedIn } from '../app/fixtures.tsx';

const STATUS = (status: string, extra = {}) => ({
  sourceDocumentId: 'sd1',
  status,
  unreadableReason: null,
  title: 'handbook.pdf',
  byteSize: 1200,
  uploadedAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});
const file = () => new File(['%PDF-1.7'], 'handbook.pdf', { type: 'application/pdf' });

let user: ReturnType<typeof userEvent.setup>;
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
});
afterEach(() => {
  vi.useRealTimers();
});

async function openDialog() {
  await user.click(await screen.findByRole('button', { name: 'Upload a file' }));
  return screen.findByRole('dialog', { name: 'Upload a file' });
}

describe('upload dialog', () => {
  it('uploads the chosen file and follows it from processing to current', async () => {
    let checks = 0;
    const { fetch } = boot(
      '/items',
      signedIn('Contributor', {
        'POST /v1/uploads': { status: 202, body: STATUS('processing') },
        'GET /v1/uploads/sd1': () => ({ body: STATUS(++checks >= 1 ? 'current' : 'processing') }),
      }),
    );
    const dialog = await openDialog();
    await expectNoAxeViolations(dialog);
    await user.upload(within(dialog).getByLabelText('File'), file());
    await user.click(within(dialog).getByRole('button', { name: 'Upload' }));
    expect(await within(dialog).findByText('handbook.pdf is being read…')).toBeTruthy();
    const [, init] = fetch.mock.calls.find(([u]) => String(u).includes('/v1/uploads'))!;
    expect(init?.body).toBeInstanceOf(FormData);
    expect((init?.body as FormData).get('file')).toBeInstanceOf(File);
    expect(new Headers(init?.headers).get('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(
      await within(dialog).findByText('handbook.pdf is ready and its knowledge is current.'),
    ).toBeTruthy();
  });

  it('says why a file could not be read', async () => {
    boot(
      '/items',
      signedIn('Contributor', {
        'POST /v1/uploads': {
          status: 202,
          body: STATUS('unreadable', { unreadableReason: 'The PDF is password protected.' }),
        },
      }),
    );
    const dialog = await openDialog();
    await user.upload(within(dialog).getByLabelText('File'), file());
    await user.click(within(dialog).getByRole('button', { name: 'Upload' }));
    expect(
      await within(dialog).findByText(
        'handbook.pdf could not be read: The PDF is password protected.',
      ),
    ).toBeTruthy();
  });

  it('asks for a file before uploading', async () => {
    const { fetch } = boot('/items', signedIn('Contributor'));
    const dialog = await openDialog();
    await user.click(within(dialog).getByRole('button', { name: 'Upload' }));
    expect(within(dialog).getByText('Choose a file.')).toBeTruthy();
    expect(fetch.mock.calls.some(([u]) => String(u).includes('/v1/uploads'))).toBe(false);
  });

  it('shows the refusal for a file that is too large', async () => {
    boot(
      '/items',
      signedIn('Contributor', { 'POST /v1/uploads': problem(413, 'payload-too-large') }),
    );
    const dialog = await openDialog();
    await user.upload(within(dialog).getByLabelText('File'), file());
    await user.click(within(dialog).getByRole('button', { name: 'Upload' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('The file is too large.');
  });

  it('is not offered to a Reader', async () => {
    boot('/items', signedIn('Reader'));
    await screen.findByRole('navigation', { name: 'Main' });
    expect(screen.queryByRole('button', { name: 'Upload a file' })).toBeNull();
  });
});
