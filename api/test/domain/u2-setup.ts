/**
 * U2 business-logic fixture: the U2 fixture plus the services' dependencies (job queue, Better
 * Auth for organisations, a recording `Notify`), and principals for acme's Admin and Contributor.
 */
import pg from 'pg';
import type PgBoss from 'pg-boss';
import type { Principal } from '../../src/access/principal.ts';
import { createApiAuth } from '../../src/auth.ts';
import { createJobQueue, startBoss, type JobQueue } from '../../src/jobs/job-queue.ts';
import type { ServiceDeps } from '../../src/identity/index.ts';
import { u2Fixture, type OrgName, type U2Fixture } from '../u2-fixture.ts';

export interface DomainU2 extends U2Fixture {
  deps: ServiceDeps;
  /** U19: the same queue with every operation (dead letters included). */
  jobQueue: JobQueue;
  notices: { recipientId: string; kind: string; subjectRef: string }[];
  admin: Principal;
  contributor: Principal;
  person(org: OrgName, id: string, role: string): Principal;
  jobs(type: string): Promise<{ organisationId: string; payload: Record<string, unknown> }[]>;
}

export async function domainU2(
  options: { installMode?: 'hosted' | 'self-hosted' } = {},
): Promise<DomainU2> {
  const f = await u2Fixture();
  const boss: PgBoss = await startBoss(f.t.url('ce_api'), 2);
  const queue = createJobQueue(boss);
  const pool = new pg.Pool({ connectionString: f.t.url('ce_api'), max: 3 });
  const notices: DomainU2['notices'] = [];
  const auth = createApiAuth({
    pool,
    db: f.db,
    secret: f.s.env.BETTER_AUTH_SECRET!,
    baseDomain: 'localhost',
    publicPort: 443,
    queue,
  });
  const deps: ServiceDeps = {
    db: f.db,
    sys: f.sys,
    auth,
    queue,
    notify: {
      notify: async (_trx, recipientId, kind, subjectRef) =>
        void notices.push({ recipientId, kind, subjectRef }),
    },
    install: { installMode: options.installMode ?? 'hosted', hostingRegion: 'eu-west-2' },
    now: () => new Date(),
  };
  const person = (org: OrgName, id: string, role: string): Principal => ({
    kind: 'user',
    id,
    role,
    organisationId: f.s[org].organisationId,
  });
  return {
    ...f,
    deps,
    jobQueue: queue,
    notices,
    admin: person('acme', f.s.acme.ownerId, 'Admin'),
    contributor: person('acme', f.s.acme.contributorId, 'Contributor'),
    person,
    async jobs(type) {
      const { rows } = await f.su(
        'SELECT data FROM pgboss.job WHERE name = $1 ORDER BY created_on',
        [type],
      );
      return rows.map(
        (r) => r.data as { organisationId: string; payload: Record<string, unknown> },
      );
    },
    async close() {
      await boss.stop({ graceful: false, wait: true });
      await pool.end();
      await f.close();
    },
  };
}
