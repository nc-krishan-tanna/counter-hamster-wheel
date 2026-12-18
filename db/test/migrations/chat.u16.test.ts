import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../../test/postgres.ts';
import { seedOrganisations, type Seeded } from '../../../test/fixtures.ts';
import { insertWorkspace } from '../u2-data.ts';

/** U16 entities.md; migration 0027 (BR5, BR6): chat keys, status, DM reference, chat switch. */
describe('U16 chat assistant migration 0027', () => {
  let t: TestDb;
  let s: Seeded;
  const m = (text: string, params: unknown[] = []) => t.pool('ce_migrate').query(text, params);

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
  });
  afterAll(() => t.close());

  async function asApi(organisationId: string, text: string, params: unknown[] = []) {
    const client = await t.pool('ce_api').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [organisationId]);
      return await client.query(text, params);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  const columns = async (table: string) =>
    (
      await m(
        `SELECT column_name, is_nullable, column_default FROM information_schema.columns
          WHERE table_name = $1`,
        [table],
      )
    ).rows as { column_name: string; is_nullable: string; column_default: string | null }[];

  it('adds the link keys, display name and status with active as default', async () => {
    const cols = await columns('chat_workspace_links');
    expect(cols.map((c) => c.column_name)).toEqual(
      expect.arrayContaining(['sealed_credentials', 'display_name', 'status']),
    );
    const ws = await insertWorkspace(t, s.acme);
    const { rows } = await m(
      `SELECT status, sealed_credentials, display_name FROM chat_workspace_links
        WHERE chat_workspace_link_id = $1`,
      [ws.linkId],
    );
    expect(rows).toEqual([{ status: 'active', sealed_credentials: null, display_name: null }]);
  });

  it('accepts only active or failing as a link status', async () => {
    const ws = await insertWorkspace(t, s.acme);
    await expect(
      m(`UPDATE chat_workspace_links SET status = 'weird' WHERE chat_workspace_link_id = $1`, [
        ws.linkId,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    await m(
      `UPDATE chat_workspace_links SET status = 'failing' WHERE chat_workspace_link_id = $1`,
      [ws.linkId],
    );
  });

  it('adds dm_reference to identity links, the chat switch and chat_delivered_at', async () => {
    expect((await columns('chat_identity_links')).map((c) => c.column_name)).toContain(
      'dm_reference',
    );
    const pref = (await columns('notification_preferences')).find((c) => c.column_name === 'chat');
    expect(pref).toMatchObject({ is_nullable: 'NO', column_default: 'true' });
    expect((await columns('notifications')).map((c) => c.column_name)).toContain(
      'chat_delivered_at',
    );
  });

  it('accepts the chat-app-failing kind and chat-workspace subject type', async () => {
    const ws = await insertWorkspace(t, s.acme);
    await m(
      `INSERT INTO notifications (organisation_id, recipient_id, kind, subject_type, subject_id)
       VALUES ($1, $2, 'chat-app-failing', 'chat-workspace', $3)`,
      [s.acme.organisationId, s.acme.ownerId, ws.linkId],
    );
    await m(
      `INSERT INTO notification_preferences (organisation_id, user_id, kind, chat)
       VALUES ($1, $2, 'chat-app-failing', false)`,
      [s.acme.organisationId, s.acme.ownerId],
    );
    await expect(
      m(
        `INSERT INTO notifications (organisation_id, recipient_id, kind, subject_type, subject_id)
         VALUES ($1, $2, 'not-a-kind', 'chat-workspace', $3)`,
        [s.acme.organisationId, s.acme.ownerId, randomUUID()],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('keeps one link per platform and external workspace', async () => {
    const ws = await insertWorkspace(t, s.acme, 'T-ONE');
    await expect(insertWorkspace(t, s.acme, ws.externalWorkspaceId)).rejects.toMatchObject({
      code: '23505',
    });
    await expect(insertWorkspace(t, s.globex, ws.externalWorkspaceId)).rejects.toMatchObject({
      code: '23505',
    });
  });

  it("keeps globex out of acme's links and lets ce_api update the keys of its own", async () => {
    const ws = await insertWorkspace(t, s.acme);
    const a = s.acme.organisationId;
    expect(
      (
        await asApi(a, `SELECT 1 FROM chat_workspace_links WHERE chat_workspace_link_id = $1`, [
          ws.linkId,
        ])
      ).rowCount,
    ).toBe(1);
    expect(
      (
        await asApi(
          s.globex.organisationId,
          `SELECT 1 FROM chat_workspace_links WHERE chat_workspace_link_id = $1`,
          [ws.linkId],
        )
      ).rows,
    ).toEqual([]);
    expect(
      (
        await asApi(
          s.globex.organisationId,
          `UPDATE chat_workspace_links SET status = 'failing' WHERE chat_workspace_link_id = $1`,
          [ws.linkId],
        )
      ).rowCount,
    ).toBe(0);
    expect(
      (
        await asApi(
          a,
          `UPDATE chat_workspace_links SET sealed_credentials = '{"v":1}'::jsonb, status = 'failing'
            WHERE chat_workspace_link_id = $1`,
          [ws.linkId],
        )
      ).rowCount,
    ).toBe(1);
    expect(
      (
        await asApi(a, `DELETE FROM chat_workspace_links WHERE chat_workspace_link_id = $1`, [
          ws.linkId,
        ])
      ).rowCount,
    ).toBe(1);
  });
});
