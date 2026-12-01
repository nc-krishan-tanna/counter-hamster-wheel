import { describe, expect, it } from 'vitest';
import { mailConfig } from '../src/config.ts';

/**
 * U2's email settings (NFR5.2: names only, never values). Written during U3, when U1's job runner
 * moved into `api` and its covered lines no longer counted toward the worker's coverage floor.
 */
describe('worker mail configuration', () => {
  const base = { MAIL_FROM_ADDRESS: 'ce@example.org', SYSTEM_TOKEN_WORKER: 'token-1' };

  it('reads a Resend configuration with the default internal api address', () => {
    expect(
      mailConfig({ ...base, MAIL_PROVIDER: 'resend', MAIL_PROVIDER_API_KEY: 'key-1' }),
    ).toEqual({
      provider: 'resend',
      from: 'ce@example.org',
      apiKey: 'key-1',
      apiUrl: 'http://api:3000',
      systemToken: 'token-1',
    });
  });

  it('reads a Mailpit configuration and an explicit internal api address', () => {
    expect(
      mailConfig({
        ...base,
        MAIL_PROVIDER: 'mailpit',
        MAILPIT_URL: 'http://mailpit:8025',
        API_INTERNAL_URL: 'http://api.internal:3000',
      }),
    ).toMatchObject({
      provider: 'mailpit',
      mailpitUrl: 'http://mailpit:8025',
      apiUrl: 'http://api.internal:3000',
    });
  });

  it('names every missing key for the provider, never a value', () => {
    let error: unknown;
    try {
      mailConfig({ MAIL_PROVIDER: 'resend', MAIL_FROM_ADDRESS: 'secret-from@example.org' });
    } catch (e) {
      error = e;
    }
    const message = (error as Error).message;
    expect(message).toContain('SYSTEM_TOKEN_WORKER');
    expect(message).toContain('MAIL_PROVIDER_API_KEY');
    expect(message).not.toContain('secret-from');
  });

  it('refuses an unknown provider', () => {
    expect(() => mailConfig({ ...base, MAIL_PROVIDER: 'carrier-pigeon' })).toThrow(/MAIL_PROVIDER/);
  });
});
