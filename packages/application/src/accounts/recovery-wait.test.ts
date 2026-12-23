import { accounts, members, type Database } from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { leaveHousehold, leaveOptions } from '../households/leave';
import { membership } from '../households/membership';
import { hasHeadPowers } from '../households/sign-in-methods';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { askDataExport, downloadDataExport } from './data-export';
import { accountDeletionOf, deleteAccount } from './delete-account';
import { recoveryWait } from './recovery-wait';

// What waits for 7 days after a recovery with a code (ADR-0030 §2), on a real database (TEST-11)
// with a clock the tests set (TEST-2).

let db: Database;
let close: () => Promise<void>;
let queue: Awaited<ReturnType<typeof startTestQueue>>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
  queue = await startTestQueue(db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await close();
});

/** Robin's household, where Robin is the head, with their account recovered just now. */
const recovered = async () => {
  const h = await plannedHousehold(db);
  const [robin] = await h.inIt((tx) =>
    tx.select().from(members).where(eq(members.id, h.head.member.id)),
  );
  const account = robin?.accountId;
  if (!account) throw new Error('No account');
  const until = h.clock.now().add({ hours: 7 * 24 });
  await db
    .update(accounts)
    .set({
      recoveredAt: new Date(h.clock.now().epochMilliseconds),
      waitsUntil: new Date(until.epochMilliseconds),
    })
    .where(eq(accounts.id, account));
  return { h, account, waits: { ok: false, error: 'recovery-wait', until } };
};

/** Seven days later, to the minute. */
const pass = (h: PlannedHousehold) => {
  h.clock.advance({ hours: 7 * 24 });
};

describe('for 7 days after a recovery with a code (ADR-0030 §2)', () => {
  it('says until when, and nothing once they are over', async () => {
    const { h, account, waits } = await recovered();
    const context = { db, clock: h.clock };
    expect(await recoveryWait(context, account)).toEqual(waits.until);
    pass(h);
    expect(await recoveryWait(context, account)).toBeNull();
  });

  it('has a head do no more than one without two factors', async () => {
    const { h, account } = await recovered();
    const context = { db, clock: h.clock };
    const member = () => membership(context, account, h.householdId);
    expect(await member()).toMatchObject({ role: 'head', twoFactor: false });
    expect(await hasHeadPowers(context, account)).toBe(false);
    pass(h);
    expect(await member()).toMatchObject({ role: 'head', twoFactor: true });
  });

  it('refuses a copy of the data and deleting the account', async () => {
    const { h, account, waits } = await recovered();
    const context = {
      db,
      clock: h.clock,
      queue,
      account,
      recentSignIn: true,
      counterKey: (kind: string, of: string) => `${kind} ${of}`,
      holdAccount: () => Promise.resolve('held' as const),
    };
    expect(await askDataExport(context)).toEqual(waits);
    expect(await downloadDataExport(context)).toEqual(waits);
    const page = await accountDeletionOf(context);
    if (!page.ok) throw new Error(page.error);
    const sent = { shownAs: 'former member', expected: page.expected };
    expect(await deleteAccount(context, sent)).toEqual(waits);
    expect(await db.$count(accounts, eq(accounts.id, account))).toBe(1);
    pass(h);
    expect(await askDataExport(context)).toEqual({ ok: true });
  });

  it('lets them leave, unless that closes the household', async () => {
    const { h } = await recovered();
    // Alex has an account too, so the household goes on.
    const options = await leaveOptions(h.head);
    if (!options.ok) throw new Error(options.error);
    const { expected } = options;
    expect(expected).toBe(h.alex);
    const alone = await recovered();
    await alone.h.inIt((tx) =>
      tx.update(members).set({ accountId: null }).where(eq(members.id, alone.h.alex)),
    );
    const closing = { shownAs: 'former member', expected: 'closes' };
    expect(await leaveHousehold(alone.h.head, closing)).toEqual(alone.waits);
    expect(await leaveHousehold(h.head, { shownAs: 'former member', expected })).toEqual({
      ok: true,
    });
    pass(alone.h);
    expect(await leaveHousehold(alone.h.head, closing)).toEqual({ ok: true, closed: true });
  });
});
