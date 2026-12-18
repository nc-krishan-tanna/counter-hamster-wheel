/**
 * U7 business-logic fixture: U3's knowledge-graph fixture plus the real C3 job queue on the test
 * database, U7's real `Notify`, and helpers to read queued jobs, notifications and to arrange
 * groups, service accounts and support sessions.
 */
import { randomUUID } from 'node:crypto';
import type PgBoss from 'pg-boss';
import { createJobQueue, startBoss, type JobQueue } from '../../src/jobs/job-queue.ts';
import { createNotify, type Notify } from '../../src/notifications/index.ts';
import { kgFixture, type KgFixture } from '../kg-fixture.ts';
import type { OrgName } from '../u2-fixture.ts';

export interface NotificationRow {
  notificationId: string;
  recipientId: string;
  kind: string;
  subjectType: string;
  subjectId: string;
  runDate: string | null;
  emailQueued: boolean;
  moreWaiting: number | null;
}

export interface U7Fixture extends KgFixture {
  queue: JobQueue;
  notify: Notify;
  /** Queued jobs of one type, oldest first, with their idempotency key. */
  jobs(
    type: string,
  ): Promise<{ organisationId: string; payload: Record<string, unknown>; key?: string }[]>;
  notifications(where?: { recipientId?: string; subjectId?: string }): Promise<NotificationRow[]>;
  group(org: OrgName, memberIds: string[]): Promise<string>;
  serviceAccount(org: OrgName, status?: 'active' | 'deactivated'): Promise<string>;
  supportSession(org: OrgName): Promise<string>;
  /** Empties U7's tables and the email and freshness queues between tests. */
  reset(): Promise<void>;
}

export async function u7Fixture(): Promise<U7Fixture> {
  const f = await kgFixture();
  const boss: PgBoss = await startBoss(f.t.url('ce_api'), 2);
  const queue = createJobQueue(boss);
  const notify = createNotify({ queue });
  return {
    ...f,
    queue,
    notify,
    async jobs(type) {
      const { rows } = await f.su(
        'SELECT data FROM pgboss.job WHERE name = $1 ORDER BY created_on, id',
        [type],
      );
      return rows.map((r) => {
        const d = r.data as {
          organisationId: string;
          payload: Record<string, unknown>;
          idempotencyKey?: string;
        };
        return {
          organisationId: d.organisationId,
          payload: d.payload,
          ...(d.idempotencyKey ? { key: d.idempotencyKey } : {}),
        };
      });
    },
    async notifications(where = {}) {
      const { rows } = await f.su(
        `SELECT notification_id AS "notificationId", recipient_id AS "recipientId", kind,
                subject_type AS "subjectType", subject_id AS "subjectId", run_date::text AS "runDate",
                email_queued_at IS NOT NULL AS "emailQueued", more_waiting AS "moreWaiting"
           FROM notifications
          WHERE ($1::text IS NULL OR recipient_id = $1) AND ($2::uuid IS NULL OR subject_id = $2)
          ORDER BY created_at, notification_id`,
        [where.recipientId ?? null, where.subjectId ?? null],
      );
      return rows as unknown as NotificationRow[];
    },
    async group(org, memberIds) {
      const groupId = randomUUID();
      await f.su(`INSERT INTO groups (group_id, organisation_id, name) VALUES ($1, $2, $3)`, [
        groupId,
        f.orgId(org),
        `Group ${groupId.slice(0, 8)}`,
      ]);
      for (const id of memberIds)
        await f.su(
          `INSERT INTO group_members (organisation_id, group_id, user_id) VALUES ($1, $2, $3)`,
          [f.orgId(org), groupId, id],
        );
      return groupId;
    },
    async serviceAccount(org, status = 'active') {
      const id = randomUUID();
      const keyId = randomUUID();
      await f.su(
        `INSERT INTO apikey (id, "configId", "referenceId", key, enabled, "createdAt", "updatedAt") VALUES ($1, 'default', $2, $3, false, now(), now())`,
        [keyId, id, `hash-${keyId}`],
      );
      await f.su(
        `INSERT INTO service_accounts (service_account_id, organisation_id, name, status, api_key_id) VALUES ($1, $2, 'Bot', $3, $4)`,
        [id, f.orgId(org), status, keyId],
      );
      return id;
    },
    async supportSession(org) {
      const operatorId = await f.addOperator();
      const { rows } = await f.su(
        `INSERT INTO support_sessions (organisation_id, operator_id, reason, expires_at)
         VALUES ($1, $2, 'Customer asked for help', now() + interval '1 hour') RETURNING support_session_id`,
        [f.orgId(org), operatorId],
      );
      return rows[0]!.support_session_id as string;
    },
    async reset() {
      for (const table of [
        'notifications',
        'notification_preferences',
        'reminder_log',
        'freshness_runs',
      ])
        await f.su(`DELETE FROM ${table}`);
      await f.su(
        `DELETE FROM pgboss.job WHERE name IN ('email.send', 'freshness.daily-check', 'user.deactivated', 'notification.deliver')`,
      );
    },
    async close() {
      await boss.stop({ graceful: false, wait: true });
      await f.close();
    },
  };
}
