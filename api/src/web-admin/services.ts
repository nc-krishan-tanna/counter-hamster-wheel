/**
 * U19 server work behind the web app's change and admin screens (functional spec, Contract
 * changes CC1 to CC14; security design). Roles are checked by the request pipeline before these
 * run; every read and write goes through `withOrganisation`, so row-level security applies.
 */
import { randomUUID } from 'node:crypto';
import type { Principal } from '../access/principal.ts';
import { hitLimit, LIMITS, type LimitRule } from '../access/rate-limits.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import type { ServiceDeps } from '../deps.ts';
import { ProblemError } from '../domain/errors.ts';
import { requireAction } from '../identity/index.ts';
import type { JobQueue } from '../jobs/job-queue.ts';
import {
  insertActivity,
  readSettings,
  saveSettings,
  type SettingsPatch,
} from '../settings/index.ts';
import { addressTaken, validateAddress } from '../tenancy/index.ts';
import { readLogo, type LogoType } from './logo.ts';
import {
  findLogo,
  hasNoAdmin,
  insertLogo,
  ownershipOf,
  pendingInvitations,
  readSetupGuide,
  removeLogosExcept,
  searchDirectory,
  writeSetupGuide,
} from './repo.ts';

/** The JobQueue operations the Background jobs tab needs (C3; U1's `deadLetters`). */
export type DeadLetterJobs = Pick<
  JobQueue,
  'deadLetters' | 'retryDeadLetter' | 'discardDeadLetter'
>;

/** The object-store operations a logo needs (U8's store, per organisation). */
export interface LogoStore {
  forOrganisation(organisationId: string): {
    put(key: string, body: Buffer, o?: { contentType?: string }): Promise<void>;
    get(key: string): Promise<Buffer>;
    deleteMany(keys: readonly string[]): Promise<number>;
  };
}

export interface WebAdminDeps {
  services: ServiceDeps;
  /** The bare service address (hosted sign-up). */
  baseDomain: string;
  jobs?: DeadLetterJobs;
  store?: LogoStore;
  log?: (line: Record<string, unknown>) => void;
}

export interface SettingsInput extends SettingsPatch {
  existingRawContent?: 'delete' | 'keep';
  setupStep?: number;
  setupCompleted?: true;
}

const DEAD_LETTER_ID =
  /^[a-z0-9][a-z0-9.-]{0,120}\.dead\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUGGESTION_ENDINGS = ['ltd', 'hq', 'team', 'org', '2', '3'];

const refuse = (field: string, message: string) =>
  new ProblemError('validation-failed', [{ field, message }]);

const unavailable = () => new ProblemError('dependency-unavailable');

export function createWebAdmin(d: WebAdminDeps) {
  const { services } = d;
  const hosted = () => services.install.installMode === 'hosted';
  const inOrg = <T>(p: Principal, fn: Parameters<typeof withOrganisation<T>>[2]) =>
    withOrganisation(services.db, p.organisationId, fn, { readOnly: p.readOnly });
  const log = d.log ?? (() => undefined);

  async function limit(rule: LimitRule, value: string) {
    const hit = await hitLimit(services.db, rule, value, services.now());
    if (hit.allowed) return;
    throw Object.assign(new ProblemError('rate-limited'), { retryAfter: hit.retryAfterSeconds });
  }

  function jobs() {
    if (!d.jobs) throw unavailable();
    return d.jobs;
  }

  /** A dead letter of the caller's organisation, or 404 for any other id. */
  async function onDeadLetter(id: string, act: (j: DeadLetterJobs) => Promise<void>) {
    if (!DEAD_LETTER_ID.test(id)) throw new ProblemError('not-found');
    try {
      await act(jobs());
    } catch (error) {
      if ((error as Error).message === 'dead letter not found') throw new ProblemError('not-found');
      throw error;
    }
  }

  async function suggestionFor(address: string) {
    for (const ending of SUGGESTION_ENDINGS) {
      const candidate = `${address.slice(0, 39 - ending.length)}-${ending}`;
      if (validateAddress(candidate) === null && !(await addressTaken(services.db, candidate)))
        return candidate;
    }
    return undefined;
  }

  /** Removes stored logo files after the rows went; a failure is logged, never shown (NFR6.1). */
  async function deleteLogoFiles(organisationId: string, keys: string[]) {
    if (keys.length === 0 || !d.store) return;
    await d.store
      .forOrganisation(organisationId)
      .deleteMany(keys)
      .catch(() => log({ msg: 'logo.delete-failed', organisationId, count: keys.length }));
  }

  /** U2's settings; an Admin also gets the setup guide's step and finishing time (CC8). */
  async function readOrganisationSettings(
    p: Principal,
  ): Promise<
    Awaited<ReturnType<typeof readSettings>> & Partial<Awaited<ReturnType<typeof readSetupGuide>>>
  > {
    const settings = await readSettings(services, p);
    if (p.role !== 'Admin') return settings;
    return { ...settings, ...(await inOrg(p, (trx) => readSetupGuide(trx))) };
  }

  return {
    /** CC9: what the start-up check needs beside the name and status. */
    async publicFields(organisationId: string) {
      if (hosted()) return { hosted: true, setupOpen: false };
      const setupOpen = await withOrganisation(services.db, organisationId, hasNoAdmin, {
        readOnly: true,
      });
      return { hosted: false, setupOpen };
    },

    /** CC10: only the hosted service has a sign-up address. */
    signupInfo() {
      if (!hosted()) throw new ProblemError('not-found');
      return { serviceAddress: d.baseDomain };
    },

    /** CC11 (NFR5.6): whether an address is free; never who holds it. */
    async addressAvailability(address: string, ip: string) {
      if (!hosted()) throw new ProblemError('not-found');
      await limit(LIMITS.signupCheckIp, ip);
      const wanted = address.toLowerCase();
      const bad = validateAddress(wanted);
      if (bad === 'validation-failed') throw refuse('address', 'Not a valid address.');
      if (bad === null && !(await addressTaken(services.db, wanted))) return { available: true };
      const suggestion = await suggestionFor(wanted);
      return { available: false, ...(suggestion ? { suggestion } : {}) };
    },

    /** CC1: the organisation's failed jobs; type, error, attempts and time, never the payload. */
    async deadLetters(p: Principal, o: { type?: string; cursor?: string; limit: number }) {
      const queue = jobs();
      const page = await inOrg(p, (trx) => queue.deadLetters(trx, o)).catch((error: Error) => {
        if (error.message === 'invalid dead-letter cursor') throw refuse('cursor', 'Not valid.');
        throw error;
      });
      return {
        deadLetters: page.deadLetters.map((dl) => ({
          deadLetterId: dl.deadLetterId,
          type: dl.job.type,
          error: dl.lastError,
          attempts: dl.attempts,
          failedAt: dl.deadLetteredAt,
        })),
        nextCursor: page.nextCursor,
      };
    },

    /** CC2 (NFR9.1): runs the job again; recorded in the Admin activity record. */
    retryDeadLetter: (p: Principal, id: string) =>
      onDeadLetter(id, (queue) =>
        inOrg(p, async (trx) => {
          await queue.retryDeadLetter(trx, id);
          await insertActivity(trx, {
            actorId: p.id,
            action: 'dead-letter.retried',
            subjectRef: `dead-letter:${id}`,
          });
        }),
      ),

    /** CC3 (NFR9.1): drops the job for good, with the Admin's reason recorded. */
    async discardDeadLetter(p: Principal, id: string, reason: string) {
      const why = reason.trim();
      if (why.length === 0 || why.length > 500) throw new ProblemError('reason-required');
      return onDeadLetter(id, (queue) =>
        inOrg(p, async (trx) => {
          await queue.discardDeadLetter(trx, id, why);
          await insertActivity(trx, {
            actorId: p.id,
            action: 'dead-letter.discarded',
            subjectRef: `dead-letter:${id}`,
            changedFields: { reason: why },
          });
        }),
      );
    },

    /** CC5: the owner picker; people only (a service account never picks owners). */
    async directory(p: Principal, q: string) {
      if (p.kind !== 'user') throw new ProblemError('forbidden');
      requireAction(p, 'propose');
      const text = q.trim();
      if (text.length === 0) throw refuse('q', 'Type at least one character.');
      return { entries: await inOrg(p, (trx) => searchDirectory(trx, text)) };
    },

    /** CC6: what a person owns, for the deactivation confirmation. */
    async ownership(p: Principal, userId: string) {
      const found = await inOrg(p, (trx) => ownershipOf(trx, userId));
      if (!found) throw new ProblemError('not-found');
      return found;
    },

    /** CC12: pending invitations, newest first. */
    invitations: (p: Principal, o: { limit: number; cursor?: string }) =>
      inOrg(p, (trx) => pendingInvitations(trx, o)),

    readOrganisationSettings,

    /** U2's settings save plus CC8's setup guide and CC7's `logoRef` check (NFR5.5). */
    async saveOrganisationSettings(p: Principal, body: SettingsInput) {
      requireAction(p, 'admin');
      const { setupStep, setupCompleted, ...patch } = body;
      if (
        setupStep !== undefined &&
        !(Number.isInteger(setupStep) && setupStep >= 1 && setupStep <= 4)
      )
        throw refuse('setupStep', 'Use a step from 1 to 4.');
      const logoRef = patch.logoRef;
      if (typeof logoRef === 'string' && !(await inOrg(p, (trx) => findLogo(trx, logoRef))))
        throw refuse('logoRef', 'Upload the logo first.');
      if (Object.keys(patch).length > 0) await saveSettings(services, p, patch);
      const gone = await inOrg(p, async (trx) => {
        if (setupStep !== undefined || setupCompleted)
          await writeSetupGuide(trx, {
            ...(setupStep !== undefined ? { step: setupStep } : {}),
            ...(setupCompleted ? { completedAt: services.now() } : {}),
          });
        return logoRef === undefined ? [] : removeLogosExcept(trx, logoRef);
      });
      await deleteLogoFiles(p.organisationId, gone);
      return readOrganisationSettings(p);
    },

    /** CC7: checks and stores an uploaded logo; replaces the previous unsaved one. */
    async uploadLogo(p: Principal, bytes: Buffer) {
      requireAction(p, 'admin');
      await limit(LIMITS.logoUpload, p.organisationId);
      const logo = readLogo(bytes);
      if (!logo.ok) throw new ProblemError(logo.code, [{ field: 'file', message: logo.message }]);
      if (!d.store) throw unavailable();
      const objectKey = `${p.organisationId}/logo/${randomUUID()}`;
      const store = d.store.forOrganisation(p.organisationId);
      await store.put(objectKey, logo.bytes, { contentType: logo.contentType }).catch(() => {
        throw unavailable();
      });
      try {
        const saved = (await readSettings(services, p)).logoRef;
        const { row, gone } = await inOrg(p, async (trx) => ({
          gone: await removeLogosExcept(trx, saved),
          row: await insertLogo(trx, {
            objectKey,
            contentType: logo.contentType,
            sizeBytes: logo.bytes.length,
          }),
        }));
        await deleteLogoFiles(p.organisationId, gone);
        return { logoRef: row.logoId };
      } catch (error) {
        await deleteLogoFiles(p.organisationId, [objectKey]);
        throw error;
      }
    },

    /** The saved logo, for `GET /organisation/logo`. */
    async currentLogo(p: Principal): Promise<{ contentType: LogoType; bytes: Buffer }> {
      const ref = (await readSettings(services, p)).logoRef;
      const row = ref ? await inOrg(p, (trx) => findLogo(trx, ref)) : undefined;
      if (!row) throw new ProblemError('not-found');
      if (!d.store) throw unavailable();
      const bytes = await d.store
        .forOrganisation(p.organisationId)
        .get(row.objectKey)
        .catch((error: { code?: string }) => {
          throw error.code === 'not-found' ? new ProblemError('not-found') : unavailable();
        });
      return { contentType: row.contentType, bytes };
    },
  };
}

export type WebAdmin = ReturnType<typeof createWebAdmin>;
