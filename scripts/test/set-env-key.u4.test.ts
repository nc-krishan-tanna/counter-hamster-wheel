import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../deploy/set-env-key.sh', import.meta.url));

/** cicd-pipeline.md, Deploy job change: the value arrives on stdin and `.env` is replaced whole. */
describe('deploy/set-env-key.sh', () => {
  let dir: string;
  let env: string;
  const run = (value: string, name = 'AI_KEY_ENCRYPTION_KEYS') =>
    spawnSync('sh', [SCRIPT, env, name], { input: value, encoding: 'utf8' });
  const mode = () => statSync(env).mode & 0o777;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ce-set-env-key-'));
    env = join(dir, '.env');
    writeFileSync(env, 'BETTER_AUTH_SECRET=keep-me\n# a comment\nSYSTEM_TOKEN_WORKER=also=kept\n');
    chmodSync(env, 0o600);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('adds a missing name and keeps every other line and mode 600', () => {
    const r = run('1:dGVzdC1rZXktbm90LXJlYWwtMDEyMzQ1Njc4OWFiY2RlZg==');
    expect(r.status).toBe(0);
    expect(readFileSync(env, 'utf8')).toBe(
      'BETTER_AUTH_SECRET=keep-me\n# a comment\nSYSTEM_TOKEN_WORKER=also=kept\nAI_KEY_ENCRYPTION_KEYS=1:dGVzdC1rZXktbm90LXJlYWwtMDEyMzQ1Njc4OWFiY2RlZg==\n',
    );
    expect(mode()).toBe(0o600);
    // The value is never echoed.
    expect(r.stdout + r.stderr).not.toContain('dGVzdC1rZXkt');
  });

  it('replaces an existing value', () => {
    run('1:old');
    expect(run('2:new,1:old').status).toBe(0);
    const lines = readFileSync(env, 'utf8').split('\n');
    expect(lines.filter((l) => l.startsWith('AI_KEY_ENCRYPTION_KEYS='))).toEqual([
      'AI_KEY_ENCRYPTION_KEYS=2:new,1:old',
    ]);
    expect(lines).toContain('BETTER_AUTH_SECRET=keep-me');
    expect(mode()).toBe(0o600);
  });

  it('creates the file when there is none, with mode 600', () => {
    rmSync(env);
    expect(run('1:abc').status).toBe(0);
    expect(readFileSync(env, 'utf8')).toBe('AI_KEY_ENCRYPTION_KEYS=1:abc\n');
    expect(mode()).toBe(0o600);
  });

  it.each([
    ['an empty value', ''],
    ['a multi-line value', '1:abc\nOTHER=injected'],
    ['a trailing newline', '1:abc\n'],
  ])('refuses %s and leaves the file unchanged', (_n, value) => {
    const before = readFileSync(env, 'utf8');
    const r = run(value);
    expect(r.status).not.toBe(0);
    expect(readFileSync(env, 'utf8')).toBe(before);
  });

  it('refuses a name that is not a plain variable name', () => {
    expect(run('1:abc', 'BAD NAME').status).not.toBe(0);
    expect(run('1:abc', 'X=Y').status).not.toBe(0);
  });
});
