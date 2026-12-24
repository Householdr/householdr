import {
  accountEmails,
  accounts,
  households,
  members,
  parentalConsents,
  suspensions,
  type Database,
} from '@householdr/db';
import { announcements, startTestQueue, testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { lockWaits, recordingLogger } from '../testing';
import { addChild } from './add-child';
import { agreeToDeletion } from './delete-household';
import { deleteInactiveHouseholds, householdWarned, householdWarning } from './inactive-households';
import { leaveHousehold } from './leave';
import { householdAccess } from './membership';
import { suspendInHouseholds } from './suspension';

// Households nobody opened for 24 months (ADR-0012 §5, clarifications), on a real database of its own
// for each test (TEST-11), as the job looks at every household there is.

let db: Database;
let url: string;
let close: () => Promise<void>;
let queue: Awaited<ReturnType<typeof startTestQueue>>;
beforeEach(async () => {
  ({ db, url, close } = await testDatabase());
  queue = await startTestQueue(db);
});
afterEach(async () => {
  await queue.stop({ graceful: false });
  await close();
});

const night = async (h: PlannedHousehold) => {
  const logger = recordingLogger();
  await deleteInactiveHouseholds({ db, clock: h.clock, queue, logger });
  return logger.lines;
};

const days = (n: number) => ({ hours: n * 24 });

const exists = async (h: PlannedHousehold) =>
  (await h.inIt((tx) => tx.select({ id: households.id }).from(households))).length > 0;

const accountOf = async (h: PlannedHousehold, member: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ account: members.accountId }).from(members).where(eq(members.id, member)),
  );
  if (!row?.account) throw new Error('No account.');
  return row.account;
};

/** The accounts a warning waits to be sent to. */
const waiting = async () =>
  (await db.select({ to: accountEmails.accountId }).from(accountEmails)).map(({ to }) => to);

/** Sends the warnings that wait, as the worker does, or drops them as after their last try. */
const mail = async (h: PlannedHousehold, { arrives = true } = {}) => {
  const said = [];
  for (const { id, householdId, accountId } of await db.select().from(accountEmails)) {
    if (!householdId || !accountId) throw new Error('Not a warning.');
    const about = { household: householdId, account: accountId };
    const warning = await householdWarning({ db, clock: h.clock }, about);
    if (warning && arrives) await householdWarned({ db }, about, warning.deletionDay);
    if (warning) said.push(warning);
    await db.delete(accountEmails).where(eq(accountEmails.id, id));
  }
  return said;
};

const opens = async (h: PlannedHousehold, member: string) =>
  householdAccess({ db, clock: h.clock }, await accountOf(h, member), h.householdId, {
    opens: true,
  });

/** Robin's household, last opened 24 months ago today, on 8 October 2024. */
const unopened = async () => {
  const h = await plannedHousehold(db);
  await h.inIt((tx) => tx.update(households).set({ lastOpenedOn: '2024-10-08' }));
  return h;
};

/** The same, whose head was warned today, on 8 October 2026: it is deleted on 8 November. */
const warned = async () => {
  const h = await unopened();
  await night(h);
  expect(await mail(h)).toEqual([{ name: 'Ash Lane', deletionDay: '2026-11-08' }]);
  return h;
};

const makeHead = (h: PlannedHousehold, member: string) =>
  h.inIt((tx) => tx.update(members).set({ role: 'head' }).where(eq(members.id, member)));

const suspend = async (h: PlannedHousehold, member: string) => {
  const accountId = await accountOf(h, member);
  await db.transaction(async (tx) => {
    const suspendedAt = new Date(h.clock.now().epochMilliseconds);
    await tx
      .insert(suspensions)
      .values({ accountId, reason: 'taken-over', caseNumber: '1', suspendedAt });
    await suspendInHouseholds(tx, h.clock, accountId);
  });
};

describe('the warning that an unopened household is deleted (ADR-0012 §5)', () => {
  it('goes to its heads alone, 24 months after it was last opened and not a day sooner', async () => {
    const h = await unopened();
    h.clock.advance(days(-1));
    await night(h);
    expect(await waiting()).toEqual([]);
    h.clock.advance(days(1));
    await night(h);
    expect(await waiting()).toEqual([await accountOf(h, h.robin)]);
  });

  it('goes to each head, once, also when the job runs again or twice at once', async () => {
    const h = await unopened();
    await makeHead(h, h.alex);
    await Promise.all([night(h), night(h)]);
    await night(h);
    const both = [await accountOf(h, h.robin), await accountOf(h, h.alex)];
    expect((await waiting()).sort()).toEqual(both.sort());
  });

  it('isn’t sent any more once someone opened it', async () => {
    const h = await unopened();
    await night(h);
    await opens(h, h.alex);
    expect(await mail(h)).toEqual([]);
  });

  it('is of no household that closed, or is paused (ADR-0018 §8)', async () => {
    const closed = await unopened();
    const head = { ...closed.head, recentSignIn: true };
    expect(await agreeToDeletion(head, { step: 'start-closes' })).toMatchObject({ closed: true });
    const paused = await unopened();
    await suspend(paused, paused.alex);
    await suspend(paused, paused.robin);
    await night(paused);
    expect(await waiting()).toEqual([]);
  });

  it('announces, logs and shows nothing to the household (SEC-11, SEC-14)', async () => {
    const h = await unopened();
    const heard = await announcements(url);
    try {
      const said = await heard.during(async () => {
        await night(h);
        await mail(h);
        await opens(h, h.alex);
      });
      expect(said).toEqual([]);
    } finally {
      await heard.close();
    }
  });
});

describe('deleting an unopened household (ADR-0012 §5, clarifications)', () => {
  it('happens on the day its head was told, after 30 whole days, for it alone', async () => {
    const h = await warned();
    const other = await plannedHousehold(db);
    h.clock.advance(days(30));
    await night(h);
    expect(await exists(h)).toBe(true);
    h.clock.advance(days(1));
    await Promise.all([night(h), night(h)]);
    expect(await exists(h)).toBe(false);
    expect(await exists(other)).toBe(true);
    // The accounts of its members aren't the household's.
    expect(await db.$count(accounts)).toBe(4);
    expect(await waiting()).toEqual([]);
  });

  it('keeps the consents given in it, with the child’s name, for their year', async () => {
    const h = await warned();
    const child = await addChild(
      {
        ...h.head,
        consentText: { text: 'I agree.', language: 'en' },
      },
      { name: 'Mia', birthDate: '2018-03-02', consent: true },
    );
    expect(child).toMatchObject({ ok: true });
    h.clock.advance(days(31));
    await night(h);
    expect(await exists(h)).toBe(false);
    const kept = await h.inIt((tx) => tx.select().from(parentalConsents));
    expect(kept).toMatchObject([{ memberId: null, childName: 'Mia' }]);
  });

  it('doesn’t happen when any member opened it, even on the last day, and starts over', async () => {
    const h = await warned();
    h.clock.advance(days(30));
    await opens(h, h.alex);
    h.clock.advance(days(1));
    await night(h);
    expect(await exists(h)).toBe(true);
    // 24 months on, it is warned of again before anything else.
    h.clock.advance(days(731));
    await night(h);
    expect(await exists(h)).toBe(true);
    expect(await waiting()).toHaveLength(1);
  });

  it('starts over when someone opened it while its warning was being sent', async () => {
    const h = await unopened();
    await night(h);
    const about = { household: h.householdId, account: await accountOf(h, h.robin) };
    const warning = await householdWarning({ db, clock: h.clock }, about);
    if (!warning) throw new Error('No warning.');
    await opens(h, h.alex);
    await householdWarned({ db }, about, warning.deletionDay);
    await db.delete(accountEmails);
    // 24 months on, it is warned of again before anything else.
    h.clock.advance(days(731));
    await night(h);
    expect(await exists(h)).toBe(true);
    expect(await waiting()).toEqual([about.account]);
  });

  it('never happens without an e-mail that was sent, which is tried again every week', async () => {
    const h = await unopened();
    expect(await night(h)).toEqual([]);
    await mail(h, { arrives: false });
    h.clock.advance(days(6));
    await night(h);
    expect(await waiting()).toEqual([]);
    h.clock.advance(days(1));
    expect(await night(h)).toEqual([
      { level: 'warn', event: 'inactive-households.not-warned', fields: { households: 1 } },
    ]);
    h.clock.advance(days(400));
    await mail(h, { arrives: false });
    await night(h);
    expect(await exists(h)).toBe(true);
    // Sent at last, its 30 days start then.
    const [told] = await mail(h);
    expect(told?.deletionDay).toBe('2027-12-20');
    h.clock.advance(days(30));
    await night(h);
    expect(await exists(h)).toBe(true);
    h.clock.advance(days(1));
    await night(h);
    expect(await exists(h)).toBe(false);
  });

  it('waits for the last day any of its heads was told', async () => {
    const h = await unopened();
    await makeHead(h, h.alex);
    await night(h);
    const [first, second] = await db.select().from(accountEmails);
    if (!first?.accountId || !second?.accountId) throw new Error('Not two warnings.');
    const about = { household: h.householdId, account: first.accountId };
    await householdWarned({ db }, about, '2026-11-08');
    await db.delete(accountEmails).where(eq(accountEmails.id, first.id));
    h.clock.advance(days(2));
    expect(await mail(h)).toMatchObject([{ deletionDay: '2026-11-10' }]);
    h.clock.advance(days(30));
    await night(h);
    expect(await exists(h)).toBe(true);
    h.clock.advance(days(1));
    await night(h);
    expect(await exists(h)).toBe(false);
  });

  it('waits for a head who is told, when the one who was is gone', async () => {
    const h = await warned();
    const alex = await accountOf(h, h.alex);
    h.clock.advance(days(20));
    const left = await leaveHousehold(h.head, { shownAs: 'former member', expected: h.alex });
    expect(left).toMatchObject({ ok: true });
    h.clock.advance(days(11));
    await night(h);
    expect(await exists(h)).toBe(true);
    expect(await waiting()).toEqual([alex]);
  });

  it('catches up after the worker was down for two months, on what was warned of', async () => {
    const h = await warned();
    const late = await unopened();
    h.clock.advance(days(61));
    late.clock.advance(days(61));
    await night(h);
    expect(await exists(h)).toBe(false);
    // Not warned of before: only warned now.
    expect(await exists(late)).toBe(true);
    expect(await waiting()).toEqual([await accountOf(late, late.robin)]);
  });

  it('sees who opened it while it waited for the household', async () => {
    const h = await warned();
    h.clock.advance(days(31));
    let running: Promise<unknown> = Promise.resolve();
    await h.inIt(async (tx) => {
      await tx.update(households).set({ lastOpenedOn: '2026-11-08' });
      running = night(h);
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
    });
    await running;
    expect(await exists(h)).toBe(true);
  });
});
