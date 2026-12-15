/** NFR6.2: a server fault is logged as its problem code and request id only; refusals are not. */
import { describe, expect, it, vi } from 'vitest';
import { api } from '../../src/lib/api.ts';
import { problem, stubFetch } from '../fetch-stub.ts';

describe('page logging', () => {
  it('logs the code and request id of a server fault, and nothing of the body', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fault = problem(500, 'internal');
    stubFetch({ 'POST /v1/items': { ...fault, headers: { 'x-request-id': 'req-123' } } });
    await expect(api.post('/items', { title: 'Private title' })).rejects.toThrow('internal');
    expect(warn).toHaveBeenCalledWith('api problem internal request req-123');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('Private title');
  });

  it('does not log a refusal', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    stubFetch({ 'GET /v1/items/x': problem(404, 'not-found') });
    await expect(api.get('/items/x')).rejects.toThrow('not-found');
    expect(warn).not.toHaveBeenCalled();
  });
});
