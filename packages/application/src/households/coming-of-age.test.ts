import {
  accountEmails,
  accountGuardians,
  accounts,
  households,
  members,
  notifications,
  guardianRequests,
  profileGuardians,
  shareChanges,
  suspensions,
  type Database,
} from '@householdr/db';
import { announcements, testDatabase } from '@householdr/db/testing';
import { notificationCategories } from '@householdr/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { householdNotifications } from '../notifications/household-notifications';
import {
  changeNotificationPreferences,
  notificationPreferencesOf,
} from '../notifications/preferences';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { mayTakeOver } from '../accounts/take-over';
import { lockWaits, managedTestAccount, recordingLogger, settableClock } from '../testing';
import { makeGrownChildrenAdults } from './coming-of-age';
import { correctProfile } from './correct-profile';
import { ownHouseholdToCreate } from './create-own-household';

// A child becomes an adult at 18 (ADR-0010 §7), on a real database (TEST-11) with fixed dates
// (TEST-2). The households' clock starts on Thursday 8 October 2026, 10:00 in Brussels.

let db: Database;
let owner: Database;
let url: string;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, owner, url, close } = await testDatabase());
});
afterAll(() => close());

const run = (at: string, logger = recordingLogger()) =>
  makeGrownChildrenAdults({ db, clock: settableClock(Temporal.Instant.from(at)), logger });

const accountOf = async (h: PlannedHousehold, id: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ accountId: members.accountId }).from(members).where(eq(members.id, id)),
  );
  if (!row?.accountId) throw new Error('No account');
  return row.accountId;
};

/** A household with Kim, a child born `birthDate` whom both Robin, the head, and Alex guard. */
const withKim = async (
  birthDate: string,
  options: Parameters<typeof plannedHousehold>[1] = {},
  more: Partial<typeof members.$inferInsert> = {},
) => {
  const h = await plannedHousehold(db, options);
  const { householdId } = h;
  const guards = [await accountOf(h, h.robin), await accountOf(h, h.alex)];
  const kim = await h.inIt(async (tx) => {
    const [row] = await tx
      .insert(members)
      .values({
        ...{ householdId, name: 'Kim', role: 'child', birthDate },
        joinedAt: new Date('2026-10-01T00:00:00Z'),
        ...more,
      })
      .returning({ id: members.id });
    if (!row) throw new Error('No Kim');
    await tx
      .insert(profileGuardians)
      .values(guards.map((accountId) => ({ householdId, memberId: row.id, accountId })));
    return row.id;
  });
  return { ...h, kim };
};
type WithKim = Awaited<ReturnType<typeof withKim>>;

const kimNow = async (h: WithKim) => {
  const [row] = await h.inIt((tx) =>
    tx
      .select({ role: members.role, birthDate: members.birthDate, version: members.version })
      .from(members)
      .where(eq(members.id, h.kim)),
  );
  return row;
};
const child = (birthDate: string) => ({ role: 'child', birthDate, version: 1 });
const adult = { role: 'adult', birthDate: null, version: 2 };

/** An account of a child's own, born `birthDate`, with a confirmed address. */
const childsAccount = async (birthDate: string) => {
  const email = `kim-${crypto.randomUUID()}@example.org`;
  const [row] = await db
    .insert(accounts)
    .values({ name: 'Kim', email, emailVerified: true, culture: 'en-BE', birthDate })
    .returning({ id: accounts.id });
  if (!row) throw new Error('No account');
  return row.id;
};
const birthDateOf = async (id: string) => {
  const [row] = await db.select().from(accounts).where(eq(accounts.id, id));
  return row?.birthDate;
};

const guardians = (h: WithKim) => h.inIt((tx) => tx.select().from(profileGuardians));
const told = (h: WithKim) =>
  h.inIt((tx) =>
    tx
      .select({
        to: notifications.memberId,
        kind: notifications.kind,
        subject: notifications.subjectId,
        push: notifications.pushAfter,
        email: notifications.emailAfter,
      })
      .from(notifications)
      .where(eq(notifications.subjectId, h.kim)),
  );

describe('a child who turns 18 (ADR-0010 §7)', () => {
  it('becomes an adult, without a birth date or guardians, and heads and guardians are told once', async () => {
    const h = await withKim('2008-10-08');
    await db.insert(guardianRequests).values({
      ...{ householdId: h.householdId, memberId: h.kim, askedBy: await accountOf(h, h.robin) },
      ...{ kind: 'profile.delete', expiresAt: new Date('2027-01-01T00:00:00Z') },
    });
    await run('2026-10-08T00:03:00Z');
    expect(await kimNow(h)).toEqual(adult);
    expect(await guardians(h)).toEqual([]);
    // Nobody decides about them together any more (ADR-0029, clarification).
    expect(await db.$count(guardianRequests, eq(guardianRequests.memberId, h.kim))).toBe(0);
    const notice = { kind: 'member.came-of-age', subject: h.kim };
    const at = new Date('2026-10-08T00:03:00Z');
    // Robin is a head and a guardian, and still gets one, which may be pushed. Alex, a guardian who
    // isn't a head, has it in the list only (ADR-0014 §2, clarification).
    const notices = await told(h);
    expect(notices).toHaveLength(2);
    expect(notices).toEqual(
      expect.arrayContaining([
        { to: h.robin, ...notice, push: at, email: at },
        { to: h.alex, ...notice, push: null, email: null },
      ]),
    );
    const listed = await householdNotifications({ ...h.head, flags: { isOn: () => false } });
    expect(listed.ok && listed.notifications).toMatchObject([
      { about: { kind: 'member.came-of-age', member: 'Kim' } },
    ]);
    // Run again, nothing more happens (CODE-19).
    await run('2026-10-08T01:03:00Z');
    expect(await kimNow(h)).toEqual(adult);
    expect(await told(h)).toHaveLength(2);
  });

  it('does so on that day in the household’s time zone, not before', async () => {
    const brussels = await withKim('2008-10-09');
    const azores = await withKim('2008-10-09', { timeZone: 'Atlantic/Azores', country: 'PT' });
    // 9 October begins at 22:00 UTC in Brussels, and at midnight UTC in the Azores.
    await run('2026-10-08T21:59:59Z');
    expect(await kimNow(brussels)).toEqual(child('2008-10-09'));
    expect(await guardians(brussels)).toHaveLength(2);
    await run('2026-10-08T22:00:00Z');
    expect(await kimNow(brussels)).toEqual(adult);
    expect(await kimNow(azores)).toEqual(child('2008-10-09'));
    await run('2026-10-09T00:00:00Z');
    expect(await kimNow(azores)).toEqual(adult);
  });

  it('born on 29 February, does so on 1 March (ADR-0001 §4, clarification)', async () => {
    const h = await withKim('2008-02-29');
    await run('2026-02-28T22:59:59Z');
    expect(await kimNow(h)).toEqual(child('2008-02-29'));
    await run('2026-02-28T23:00:00Z');
    expect(await kimNow(h)).toEqual(adult);
  });

  it('is caught up on after missed days, also while the household is in setup', async () => {
    const h = await withKim('2008-09-20', { started: null });
    await run('2026-10-08T08:00:00Z');
    expect(await kimNow(h)).toEqual(adult);
  });

  it('waits while the household is closed or paused, and is caught up on once it goes on', async () => {
    const closed = await withKim('2008-10-08');
    const close = (closedAt: Date | null) =>
      closed.inIt((tx) => tx.update(households).set({ closedAt }));
    await close(new Date('2026-10-07T08:00:00Z'));
    const paused = await withKim('2008-10-08');
    const suspended = [await accountOf(paused, paused.robin), await accountOf(paused, paused.alex)];
    // With an account, which waits with the profile.
    const accountId = await managedTestAccount(db, {
      ...{ birthDate: '2008-10-08', guardians: suspended },
    });
    await paused.inIt((tx) =>
      tx.update(members).set({ accountId }).where(eq(members.id, paused.kim)),
    );
    const guarded = () => db.$count(accountGuardians, eq(accountGuardians.childId, accountId));
    const suspendedAt = new Date('2026-10-07T08:00:00Z');
    await db.insert(suspensions).values(
      suspended.map((accountId) => ({
        ...{ accountId, reason: 'taken-over' as const, caseNumber: '2026-1', suspendedAt },
      })),
    );
    await run('2026-10-08T08:00:00Z');
    expect(await kimNow(closed)).toEqual(child('2008-10-08'));
    expect(await kimNow(paused)).toEqual(child('2008-10-08'));
    expect(await birthDateOf(accountId)).toBe('2008-10-08');
    expect(await guarded()).toBe(2);

    await close(null);
    for (const accountId of suspended) {
      await db
        .update(suspensions)
        .set({ endedAt: new Date('2026-10-10T08:00:00Z') })
        .where(eq(suspensions.accountId, accountId));
    }
    await run('2026-10-10T09:00:00Z');
    expect(await kimNow(closed)).toEqual(adult);
    expect(await kimNow(paused)).toEqual(adult);
    expect(await birthDateOf(accountId)).toBeNull();
    expect(await guarded()).toBe(0);
  });

  it('keeps the published plan of the running week, and its share in it (ADR-0001 §4)', async () => {
    const week = '2026-10-05';
    const h = await withKim('2008-10-08', { started: week, startedNow: true });
    h.clock.advance({ hours: -3 * 24 });
    await h.task('Dishes', 100, 'daily', week);
    await draftPlan(h.head, { week });
    await publishPlan(h.head, { week, version: (await h.plan(week))?.version });
    const before = await h.plan(week);
    expect(before?.rows.map(({ member }) => member)).toContain('Kim');
    await run('2026-10-08T08:00:00Z');
    expect(await kimNow(h)).toEqual(adult);
    expect(await h.plan(week)).toEqual(before);
    // 17 as the week began, so 94%, and an adult's default from the next plan on.
    expect(
      await h.inIt((tx) =>
        tx
          .select({ from: shareChanges.fromWeek, percent: shareChanges.percent })
          .from(shareChanges)
          .where(eq(shareChanges.memberId, h.kim))
          .orderBy(shareChanges.fromWeek),
      ),
    ).toEqual([
      { from: week, percent: 94 },
      { from: '2026-10-12', percent: null },
    ]);
  });

  it('as a former member, loses the birth date and guardians, and nobody is told', async () => {
    const h = await withKim('2008-10-08', {}, { leftAt: new Date('2026-10-03T08:00:00Z') });
    await run('2026-10-08T08:00:00Z');
    expect(await kimNow(h)).toEqual(adult);
    expect(await guardians(h)).toEqual([]);
    expect(await told(h)).toEqual([]);
  });

  it('who runs their own account is an adult there too, whom nobody guards any more (§1, §7)', async () => {
    const accountId = await childsAccount('2008-10-08');
    // The profile's guardians stayed when the child took the account over.
    const h = await withKim('2008-10-08', {}, { accountId, hadAccount: true });
    const start = () =>
      ownHouseholdToCreate({ db, clock: h.clock, account: accountId, terms: null });
    expect(await start()).toMatchObject({ error: 'not-allowed' });
    // What they chose to get notifications of stays as they chose it (ADR-0014 §3).
    const own = { db, clock: h.clock, account: accountId };
    const everywhere = notificationCategories.map((category) => [category, 'app']);
    const choices = {
      ...(Object.fromEntries(everywhere) as object),
      ...{
        quietStart: '20:00',
        quietEnd: '08:00',
        overviewAt: '07:30',
        emailFallback: false,
        weekSummary: false,
        version: 0,
      },
    };
    expect(await changeNotificationPreferences(own, choices)).toEqual({ ok: true });
    const chosen = await notificationPreferencesOf(own);
    await run('2026-10-07T21:59:59Z');
    expect(await birthDateOf(accountId)).toBe('2008-10-08');
    expect(await guardians(h)).toHaveLength(2);
    await run('2026-10-07T22:00:00Z');
    expect(await kimNow(h)).toEqual(adult);
    expect(await guardians(h)).toEqual([]);
    expect(await birthDateOf(accountId)).toBeNull();
    expect(await notificationPreferencesOf(own)).toEqual(chosen);
    // From now on they can start a household, once they sign in with two factors.
    expect(await start()).toMatchObject({ error: 'two-factors' });
  });

  it('with an account of their own in no household, has an adult’s from that day on', async () => {
    const [grown, tomorrow] = [
      await childsAccount('2008-10-08'),
      await childsAccount('2008-10-09'),
    ];
    await run('2026-10-07T23:59:59Z');
    expect(await birthDateOf(grown)).toBe('2008-10-08');
    await run('2026-10-08T00:00:00Z');
    expect(await birthDateOf(grown)).toBeNull();
    expect(await birthDateOf(tomorrow)).toBe('2008-10-09');
  });

  it('whose account was still managed, keeps it without a guardian, for an address of their own (§7)', async () => {
    const h = await withKim('2008-10-08');
    const guards = [await accountOf(h, h.robin), await accountOf(h, h.alex)];
    const accountId = await managedTestAccount(db, { birthDate: '2008-10-08', guardians: guards });
    await h.inIt((tx) => tx.update(members).set({ accountId }).where(eq(members.id, h.kim)));
    const now = async () => {
      const [account] = await db.select().from(accounts).where(eq(accounts.id, accountId));
      const guarded = await db.$count(accountGuardians, eq(accountGuardians.childId, accountId));
      const takesOver = await mayTakeOver({ db, clock: h.clock }, accountId);
      return { managed: account?.managed, birthDate: account?.birthDate, guarded, takesOver };
    };
    await run('2026-10-07T21:59:59Z');
    const before = { managed: true, birthDate: '2008-10-08', guarded: 2, takesOver: 'child' };
    expect(await now()).toEqual(before);
    await run('2026-10-07T22:00:00Z');
    expect(await kimNow(h)).toEqual(adult);
    const after = { managed: true, birthDate: null, guarded: 0, takesOver: 'adult' };
    expect(await now()).toEqual(after);
    // Nobody is told about the account.
    for (const id of [accountId, ...guards]) {
      expect(await db.$count(accountEmails, eq(accountEmails.accountId, id))).toBe(0);
    }
    await run('2026-10-08T22:00:00Z');
    expect(await now()).toEqual(after);
  });

  it('with a managed account in no household, has it without a guardian from that day on', async () => {
    const h = await plannedHousehold(db);
    const guardians = [await accountOf(h, h.robin)];
    const accountId = await managedTestAccount(db, { birthDate: '2008-10-08', guardians });
    await run('2026-10-08T00:00:00Z');
    expect(await birthDateOf(accountId)).toBeNull();
    expect(await db.$count(accountGuardians, eq(accountGuardians.childId, accountId))).toBe(0);
  });

  it('has an adult’s account too when a head made the profile an adult’s before', async () => {
    const accountId = await childsAccount('2008-10-08');
    const h = await withKim('2008-10-08', {}, { accountId, hadAccount: true });
    await h.inIt((tx) =>
      tx.update(members).set({ role: 'adult', birthDate: null }).where(eq(members.id, h.kim)),
    );
    await run('2026-10-07T23:59:59Z');
    expect(await birthDateOf(accountId)).toBe('2008-10-08');
    await run('2026-10-08T00:00:00Z');
    expect(await birthDateOf(accountId)).toBeNull();
  });

  it('is made an adult in a household also when an account can’t be, and the other way round', async () => {
    const refuse = (what: string, table: string) =>
      owner.$client.query(`create or replace function refuse() returns trigger language plpgsql as
        $$ begin raise 'refused'; end $$;
        create trigger refuse before update on ${table}
        for each row when (old.id = '${what}') execute function refuse()`);
    const alone = await childsAccount('2008-10-08');
    const h = await withKim('2008-10-08');
    await refuse(alone, 'auth.accounts');
    await expect(run('2026-10-08T00:03:00Z')).rejects.toThrow();
    expect(await kimNow(h)).toEqual(adult);
    await owner.$client.query('drop trigger refuse on auth.accounts');

    const other = await withKim('2008-10-08');
    await refuse(other.kim, 'members');
    await expect(run('2026-10-08T00:03:00Z')).rejects.toThrow('coming-of-age.failed');
    expect(await birthDateOf(alone)).toBeNull();
    await owner.$client.query('drop trigger refuse on members');
    await run('2026-10-08T00:03:00Z');
    expect(await kimNow(other)).toEqual(adult);
  });

  it('has an adult’s account also when others can’t be changed, which the log names by id (CODE-3)', async () => {
    // Whichever comes first, one that can be changed comes after one that can't.
    const refused = [await childsAccount('2008-10-08'), await childsAccount('2008-10-08')];
    const others = [await childsAccount('2008-10-08'), await childsAccount('2008-10-08')];
    await owner.$client.query(`create function refuse_some() returns trigger language plpgsql as
      $$ begin raise 'refused'; end $$;
      create trigger refuse_some before update on auth.accounts for each row
      when (old.id in ('${refused.join("', '")}')) execute function refuse_some()`);
    const logger = recordingLogger();
    try {
      await expect(run('2026-10-08T00:03:00Z', logger)).rejects.toThrow(
        'coming-of-age.failed: 2 accounts',
      );
    } finally {
      await owner.$client.query('drop trigger refuse_some on auth.accounts');
    }
    for (const id of others) expect(await birthDateOf(id)).toBeNull();
    for (const id of refused) expect(await birthDateOf(id)).toBe('2008-10-08');
    expect(logger.lines).toHaveLength(2);
    for (const account of refused) {
      expect(logger.lines).toContainEqual({
        level: 'error',
        event: 'coming-of-age.failed',
        fields: { account },
      });
    }
    await run('2026-10-08T00:03:00Z');
    for (const id of refused) expect(await birthDateOf(id)).toBeNull();
  });

  it('is looked for without waiting for whoever changes a household where nobody is 18', async () => {
    const h = await withKim('2016-03-01');
    await h.inIt(async (tx) => {
      await tx.select().from(households).for('update');
      await run('2026-10-08T08:00:00Z');
    });
    expect(await kimNow(h)).toEqual(child('2016-03-01'));
  });

  it('announces no change', async () => {
    const h = await withKim('2008-10-08');
    const listening = await announcements(url);
    try {
      expect(await listening.during(() => run('2026-10-08T08:00:00Z'))).toEqual([]);
    } finally {
      await listening.close();
    }
    expect(await kimNow(h)).toEqual(adult);
  });

  it('leaves younger children as they are', async () => {
    const young = await withKim('2016-03-01');
    await run('2026-10-08T08:00:00Z');
    expect(await kimNow(young)).toEqual(child('2016-03-01'));
    expect(await guardians(young)).toHaveLength(2);
  });
});

describe('a child who turns 18 at the same moment as something else (TEST-10)', () => {
  it('becomes an adult once when the job runs twice', async () => {
    const h = await withKim('2008-10-08');
    await Promise.all([run('2026-10-08T08:00:00Z'), run('2026-10-08T08:00:00Z')]);
    expect(await kimNow(h)).toEqual(adult);
    expect(await told(h)).toHaveLength(2);
  });

  it('stays as they are when the household closes', async () => {
    const h = await withKim('2008-10-08');
    let running!: Promise<unknown>;
    await h.inIt(async (tx) => {
      await tx.update(households).set({ closedAt: new Date('2026-10-08T08:00:00Z') });
      running = run('2026-10-08T08:00:00Z');
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
    });
    await running;
    expect(await kimNow(h)).toEqual(child('2008-10-08'));
  });

  it('becomes an adult once when a head makes the change too', async () => {
    const h = await withKim('2008-10-08');
    const [corrected] = await Promise.all([
      correctProfile(
        { ...h.head, consentText: { text: 'I agree.', language: 'en' } },
        {
          ...{ member: h.kim, name: 'Kim', role: 'adult', birthDate: '2008-10-08' },
          ...{ consent: undefined, version: 1 },
        },
      ),
      run('2026-10-08T08:00:00Z'),
    ]);
    expect(await kimNow(h)).toEqual(adult);
    // Whoever came first did it, and the other changed nothing.
    const kinds = new Set((await told(h)).map(({ kind }) => kind));
    expect([...kinds]).toEqual([corrected.ok ? 'guardianship.ended' : 'member.came-of-age']);
    if (!corrected.ok) expect(corrected.error).toBe('conflict');
  });
});
