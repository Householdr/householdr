import {
  accountGuardians,
  accounts,
  inHousehold,
  members,
  type Database,
  type JobQueue,
} from '@householdr/db';
import { idleQueue, startTestQueue, testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountToUnlink } from '../households/unlink-account';
import { viewHousehold } from '../households/membership';
import {
  changeNotificationPreferences,
  notificationPreferencesOf,
} from '../notifications/preferences';
import { plannedHousehold } from '../plans/testing';
import { managedTestAccount, settableClock } from '../testing';
import { accountOf } from './account';
import { askDataExport, dataExportOf, downloadDataExport } from './data-export';
import { accountDeletionOf, deleteAccount } from './delete-account';
import { accountDetailsOf, changeAccountName } from './details';
import { formerHouseholdsOf } from './former-households';

// A child's managed account (ADR-0010 §7, §9), on a real database (TEST-11). Invented accounts
// (TEST-8).

let db: Database;
let close: () => Promise<void>;
let queue: JobQueue;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
  queue = await startTestQueue(db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await close();
});

const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));

const adult = async () => {
  const [row] = await db
    .insert(accounts)
    .values({ name: 'Robin', email: `${crypto.randomUUID()}@example.org`, culture: 'en-BE' })
    .returning({ id: accounts.id });
  if (!row) throw new Error('No account');
  return row.id;
};

describe('accountOf (ADR-0010 §7, §9)', () => {
  it('says whether an account is managed, and who its guardians are', async () => {
    const [robin, alex] = [await adult(), await adult()];
    const mia = await managedTestAccount(db, { guardians: [robin, alex] });
    const found = await accountOf(db, mia);
    expect(found).toMatchObject({ id: mia, managed: true });
    expect(found.guardians.toSorted()).toEqual([robin, alex].sort());
    expect(await accountOf(db, robin)).toEqual({ id: robin, managed: false, guardians: [] });
    // One that took it over keeps its guardians (§7).
    await db
      .update(accounts)
      .set({ managed: false, email: `${mia}@example.org` })
      .where(eq(accounts.id, mia));
    expect(await accountOf(db, mia)).toMatchObject({ managed: false, guardians: found.guardians });
  });

  it('takes an account that is gone for nobody’s child', async () => {
    const id = crypto.randomUUID();
    expect(await accountOf(db, id)).toEqual({ id, managed: false, guardians: [] });
  });

  it('forgets a guardian whose account is deleted, and the guardianships of a deleted child', async () => {
    const [robin, alex] = [await adult(), await adult()];
    const mia = await managedTestAccount(db, { guardians: [robin, alex] });
    await db.delete(accounts).where(eq(accounts.id, alex));
    expect((await accountOf(db, mia)).guardians).toEqual([robin]);
    await db.delete(accounts).where(eq(accounts.id, mia));
    expect(await db.$count(accountGuardians, eq(accountGuardians.guardianId, robin))).toBe(0);
  });
});

describe('what a managed account may do itself (TEST-4, ADR-0010 §7)', () => {
  const notAllowed = { ok: false, error: 'not-allowed' };

  it('corrects its own name, and never sees its generated address', async () => {
    const context = { db, account: await managedTestAccount(db) };
    expect(await accountDetailsOf(context)).toEqual({
      ok: true,
      details: { name: 'Mia', email: null, culture: 'en-BE', version: 1 },
    });
    expect(await changeAccountName(context, { name: 'Mia P', version: 1 })).toEqual({ ok: true });
    const conflict = await changeAccountName(context, { name: 'Mia', version: 1 });
    expect(conflict).toMatchObject({ current: { email: null } });
    expect(await formerHouseholdsOf(context)).toEqual({ ok: true, households: [] });
  });

  it('leaves its notifications to its guardians (ADR-0014 §3)', async () => {
    const context = { db, clock, account: await managedTestAccount(db) };
    expect(await notificationPreferencesOf(context)).toEqual(notAllowed);
    expect(await changeNotificationPreferences(context, {})).toEqual(notAllowed);
  });

  it('downloads nothing (ADR-0012 §6, clarification)', async () => {
    const account = await managedTestAccount(db);
    const counterKey = (kind: string, id: string) => `${kind} ${id}`;
    const context = { db, clock, account, recentSignIn: true, queue, counterKey };
    expect(await dataExportOf(context)).toEqual(notAllowed);
    expect(await askDataExport(context)).toEqual(notAllowed);
    expect(await downloadDataExport(context)).toEqual(notAllowed);
  });

  it('isn’t deleted by the child (ADR-0010 §10)', async () => {
    const account = await managedTestAccount(db);
    const holdAccount = () => Promise.resolve('held' as const);
    const context = { db, clock, queue: idleQueue, account, recentSignIn: true, holdAccount };
    expect(await accountDeletionOf(context)).toEqual(notAllowed);
    const sent = { shownAs: 'name', expected: '' };
    expect(await deleteAccount(context, sent)).toEqual(notAllowed);
    expect(await db.$count(accounts, eq(accounts.id, account))).toBe(1);
  });
});

describe('a managed account in a household (ADR-0010 §7, clarification)', () => {
  it('never shows its generated address to a head', async () => {
    const h = await plannedHousehold(db);
    const birthDate = '2014-03-02';
    const accountId = await managedTestAccount(db, { birthDate });
    const [mia] = await inHousehold(db, h.householdId, (tx) =>
      tx
        .insert(members)
        .values({ householdId: h.householdId, name: 'Mia', role: 'child', birthDate, accountId })
        .returning({ id: members.id }),
    );
    if (!mia) throw new Error('No Mia');
    const view = await viewHousehold(h.head);
    expect(view.ok && view.members.find(({ id }) => id === mia.id)).toMatchObject({
      account: null,
      invitable: false,
      // Which shows that they have an account.
      unlinkable: true,
    });
    expect(view.ok && view.members.find(({ id }) => id === h.alex)?.account).toMatchObject({
      name: 'alex',
    });
    const unlinking = await accountToUnlink({ ...h.head, recentSignIn: true }, { member: mia.id });
    expect(unlinking).toMatchObject({ ok: true, account: { name: 'Mia', email: null } });
    expect(JSON.stringify([view, unlinking])).not.toContain('.invalid');
  });
});
