/**
 * Review R-01 and R-07 CI check: the deploy workflow runs only for pushes to this repository's
 * main (never a fork's pull request, which would get the live secrets), and a release publishes
 * only a commit whose live deploy succeeded. Run by `scripts/test/check-workflows.u1.test.ts`
 * ("passes on this repository"), so removing a gate fails CI; `node scripts/check-workflows.ts`
 * prints the problems and exits 1.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const DEPLOY_GATES = [
  "github.event.workflow_run.event == 'push'",
  'github.event.workflow_run.head_repository.full_name == github.repository',
];
const ANCESTRY = 'git merge-base --is-ancestor "$SHA" origin/main';
const RELEASE_NEEDS_DEPLOY = 'gh run list --workflow deploy --status success';

/** Lines with `#` comments removed (a gate written only in a comment does not count). */
const code = (text: string) => text.split('\n').map((line) => line.replace(/(^|\s)#.*$/, ''));

/** The `if:` expression of the `deploy` job: its line plus any more-indented lines after it. */
function deployJobIf(text: string): string {
  const lines = code(text);
  const job = lines.findIndex((l) => /^ {2}deploy:\s*$/.test(l));
  if (job < 0) return '';
  for (let i = job + 1; i < lines.length && !/^ {0,2}\S/.test(lines[i] ?? ''); i++) {
    const m = /^( {4})if:(.*)$/.exec(lines[i] ?? '');
    if (!m) continue;
    const parts = [m[2] ?? ''];
    for (let j = i + 1; j < lines.length && /^ {6,}\S/.test(lines[j] ?? ''); j++) {
      parts.push(lines[j] ?? '');
    }
    return parts.join(' ').replace(/\s+/g, ' ');
  }
  return '';
}

export function findWorkflowProblems(files: { deploy: string; release: string }): string[] {
  const problems: string[] = [];
  const condition = deployJobIf(files.deploy);
  for (const gate of DEPLOY_GATES) {
    if (!condition.includes(gate))
      problems.push(`deploy.yml: the deploy job's if must require ${gate}`);
  }
  const deployCode = code(files.deploy);
  if (!deployCode.some((l) => l.includes(ANCESTRY))) {
    problems.push(`deploy.yml: must verify the commit is on main (${ANCESTRY})`);
  }
  const runName = deployCode.find((l) => l.startsWith('run-name:')) ?? '';
  if (!runName.includes('github.event.inputs.sha') || !runName.includes('workflow_run.head_sha')) {
    problems.push(
      'deploy.yml: run-name must name the deployed commit (release.yml finds the deploy by it)',
    );
  }
  if (!code(files.release).some((l) => l.includes(RELEASE_NEEDS_DEPLOY))) {
    problems.push('release.yml: must require a successful deploy run of the tagged commit');
  }
  return problems;
}

export function readWorkflows(root = ROOT) {
  const read = (name: string) => readFileSync(join(root, '.github/workflows', name), 'utf8');
  return { deploy: read('deploy.yml'), release: read('release.yml') };
}

if (import.meta.main) {
  const problems = findWorkflowProblems(readWorkflows());
  for (const p of problems) console.error(p);
  process.exit(problems.length > 0 ? 1 : 0);
}
