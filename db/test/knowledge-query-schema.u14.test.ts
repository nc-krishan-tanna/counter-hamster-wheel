import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { insertApprovedItem, seedOrganisations, type Seeded } from '../../test/fixtures.ts';

const TABLES = ['conversations', 'conversation_messages', 'ask_settings', 'life_summaries'];

/** U14 entities.md (Conversation, ConversationMessage, AskSettings, LifeSummary), BR5.4, BR5.6, BR6.2, NFR14.1. */
describe('U14 knowledge query tables', () => {
  let t: TestDb;
  let s: Seeded;
  const conversationId = randomUUID();
  const impactId = randomUUID();

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    const m = t.pool('ce_migrate');
    const a = s.acme.organisationId;
    await m.query(
      `INSERT INTO conversations (conversation_id, organisation_id, user_id, title, created_at, last_message_at)
       VALUES ($1, $2, $3, 'First question', now(), now())`,
      [conversationId, a, s.acme.contributorId],
    );
    await m.query(
      `INSERT INTO conversation_messages (message_id, conversation_id, organisation_id, position, author, kind, text)
       VALUES ($1, $2, $3, 1, 'engine', 'impact', 'Impact')`,
      [impactId, conversationId, a],
    );
    await m.query(
      `INSERT INTO ask_settings (organisation_id, conversation_retention_days, updated_by, updated_at) VALUES ($1, 7, $2, now())`,
      [a, s.acme.ownerId],
    );
    await m.query(
      `INSERT INTO life_summaries (organisation_id, item_id, history_mark, overview, entries, generated_at)
       VALUES ($1, $2, 'mark', 'Overview', '[]', now())`,
      [a, (await insertApprovedItem(t, s.acme)).itemId],
    );
  });
  afterAll(() => t.close());

  async function asRole(
    role: 'ce_api' | 'ce_worker',
    organisationId: string,
    text: string,
    params: unknown[] = [],
  ) {
    const client = await t.pool(role).connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [organisationId]);
      return await client.query(text, params);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  it.each(TABLES)('%s exists with row-level security on', async (table) => {
    const { rows } = await t
      .pool('superuser')
      .query(`SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = $1`, [
        table,
      ]);
    expect(rows).toEqual([{ rowsecurity: true }]);
  });

  it.each(TABLES)(
    "hides A's %s rows from organisation B as ce_api and refuses B's update and delete",
    async (table) => {
      const a = s.acme.organisationId;
      const b = s.globex.organisationId;
      expect((await asRole('ce_api', a, `SELECT 1 FROM ${table}`)).rowCount).toBe(1);
      expect((await asRole('ce_api', b, `SELECT 1 FROM ${table}`)).rows).toEqual([]);
      expect((await asRole('ce_api', b, `DELETE FROM ${table}`)).rowCount).toBe(0);
      expect(
        (await asRole('ce_api', b, `UPDATE ${table} SET organisation_id = organisation_id`))
          .rowCount,
      ).toBe(0);
    },
  );

  it('refuses organisation B writing a conversation for A', async () => {
    await expect(
      asRole(
        'ce_api',
        s.globex.organisationId,
        `INSERT INTO conversations (conversation_id, organisation_id, user_id, created_at, last_message_at)
         VALUES ($1, $2, $3, now(), now())`,
        [randomUUID(), s.acme.organisationId, s.acme.contributorId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('gives ce_worker no access to any of the four tables', async () => {
    for (const table of TABLES)
      await expect(
        asRole('ce_worker', s.acme.organisationId, `SELECT 1 FROM ${table}`),
      ).rejects.toMatchObject({ code: '42501' });
  });

  it('deletes a conversation with its messages', async () => {
    const client = await t.pool('ce_api').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [
        s.acme.organisationId,
      ]);
      const before = await client.query(
        'SELECT count(*)::int AS n FROM conversation_messages WHERE conversation_id = $1',
        [conversationId],
      );
      expect(before.rows[0].n).toBe(1);
      await client.query('DELETE FROM conversations WHERE conversation_id = $1', [conversationId]);
      const left = await client.query(
        'SELECT count(*)::int AS n FROM conversation_messages WHERE conversation_id = $1',
        [conversationId],
      );
      expect(left.rows[0].n).toBe(0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('keeps (conversation_id, position) unique and one reply per impact message (BR5.4)', async () => {
    const m = t.pool('ce_migrate');
    const insert = (position: number, respondsTo: string | null) =>
      m.query(
        `INSERT INTO conversation_messages (conversation_id, organisation_id, position, author, kind, text, responds_to)
         VALUES ($1, $2, $3, 'engine', 'draft-declined', 'No', $4)`,
        [conversationId, s.acme.organisationId, position, respondsTo],
      );
    await expect(insert(1, null)).rejects.toMatchObject({ code: '23505' });
    await insert(2, impactId);
    await expect(insert(3, impactId)).rejects.toMatchObject({ code: '23505' });
    await m.query(`DELETE FROM conversation_messages WHERE position = 2 AND conversation_id = $1`, [
      conversationId,
    ]);
  });

  it('refuses retention days outside 1 to 90, an unknown kind and a text over 2,000', async () => {
    const m = t.pool('ce_migrate');
    for (const days of [0, 91])
      await expect(
        m.query(`UPDATE ask_settings SET conversation_retention_days = $1`, [days]),
      ).rejects.toMatchObject({ code: '23514' });
    const message = (kind: string, text: string) =>
      m.query(
        `INSERT INTO conversation_messages (conversation_id, organisation_id, position, author, kind, text)
         VALUES ($1, $2, 9, 'person', $3, $4)`,
        [conversationId, s.acme.organisationId, kind, text],
      );
    await expect(message('poem', 'x')).rejects.toMatchObject({ code: '23514' });
    await expect(message('question', 'x'.repeat(2001))).rejects.toMatchObject({ code: '23514' });
  });

  it('indexes the list and the expiry sweep (scalability design)', async () => {
    const { rows } = await t
      .pool('superuser')
      .query(`SELECT indexdef FROM pg_indexes WHERE tablename = 'conversations'`);
    const defs = rows.map((r: { indexdef: string }) => r.indexdef).join('\n');
    expect(defs).toMatch(/\(organisation_id, user_id, last_message_at\)/);
    expect(defs).toMatch(/\(organisation_id, last_message_at\)/);
  });
});
