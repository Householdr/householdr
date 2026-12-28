import {
  accounts,
  households,
  inHousehold,
  members,
  parentalConsents,
  type Database,
  type Transaction,
} from '@householdr/db';
import { idleQueue, testDatabase } from '@householdr/db/testing';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteAccount } from '../accounts/delete-account';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { recordingLogger } from '../testing';
import { deleteProfile } from './delete-profile';
import { deleteExpiredConsents } from './expired-consents';
import { deleteFormerNames } from './former-names';
import { deleteInactiveHouseholds } from './inactive-households';

// Consent records go a year after the child's profile is deleted (ADR-0012 §5, clarifications), on a
// real database (TEST-11) with fixed dates (TEST-2).

let db: Database;
let owner: Database;
let close: () => Promise<void>;
let givenBy: string;
beforeAll(async () => {
  ({ db, owner, close } = await testDatabase());
  const [account] = await db
    .insert(accounts)
    .values({ name: 'Pat', email: 'pat@example.org', culture: 'en-BE' })
    .returning({ id: accounts.id });
  if (!account) throw new Error('No account');
  givenBy = account.id;
});
afterAll(() => close());

const consent = () => ({
  givenBy,
  givenAt: new Date('2020-01-01T10:00:00Z'),
  text: 'I consent.',
  language: 'en',
});

/** Adds a child called `name`, without an account, with the consent of a parent. */
const addChild = (h: PlannedHousehold, name: string) =>
  h.inIt(async (tx) => {
    const { householdId } = h;
    const [child] = await tx
      .insert(members)
      .values({ householdId, name, role: 'child', birthDate: '2016-03-01' })
      .returning({ id: members.id });
    if (!child) throw new Error('No child');
    await tx.insert(parentalConsents).values({ householdId, memberId: child.id, ...consent() });
    return child.id;
  });

/** A household still in setup, with a child of each of `names`. */
const household = async (...names: string[]) => {
  const h = await plannedHousehold(db, { started: null });
  const children = [];
  for (const name of names) children.push(await addChild(h, name));
  const remove = async (child: string | undefined) => {
    const head = { ...h.head, recentSignIn: true };
    expect(await deleteProfile(head, { member: child })).toEqual({ ok: true });
  };
  return { h, children, remove };
};

const at = (moment: string) => ({
  db,
  clock: { now: () => Temporal.Instant.from(moment) },
  logger: recordingLogger(),
});

/** Whose consent records household `householdId` keeps: a deleted child's name, or null. */
const kept = async (householdId: string) => {
  const rows = await inHousehold(db, householdId, (tx) =>
    tx
      .select({ child: parentalConsents.childName })
      .from(parentalConsents)
      .orderBy(asc(parentalConsents.childName)),
  );
  return rows.map(({ child }) => child);
};

describe('deleteExpiredConsents (ADR-0012 §5, clarifications)', () => {
  it('deletes those of profiles deleted over a year ago, in every household, and keeps the rest', async () => {
    // Kim's profile is deleted on 8 October 2026 at 08:00 UTC, and Lou's a day later. Max stays.
    const [one, other] = [await household('Kim', 'Lou', 'Max'), await household('Noa')];
    await one.remove(one.children[0]);
    await other.remove(other.children[0]);
    one.h.clock.advance({ hours: 24 });
    await one.remove(one.children[1]);
    expect(await kept(one.h.householdId)).toEqual(['Kim', 'Lou', null]);

    await deleteExpiredConsents(at('2027-10-08T08:00:00Z'));
    expect(await kept(one.h.householdId)).toEqual(['Kim', 'Lou', null]);
    expect(await kept(other.h.householdId)).toEqual(['Noa']);
    await deleteExpiredConsents(at('2027-10-08T08:00:01Z'));
    expect(await kept(one.h.householdId)).toEqual(['Lou', null]);
    expect(await kept(other.h.householdId)).toEqual([]);
    // A profile that is there keeps its record, however old the consent.
    await deleteExpiredConsents(at('2046-10-08T08:00:00Z'));
    expect(await kept(one.h.householdId)).toEqual([null]);
  });

  it('keeps them a whole year where that has a leap day', async () => {
    const detached = async (deletedAt: string) => {
      const { h } = await household();
      await h.inIt((tx) =>
        tx.insert(parentalConsents).values({
          ...{ householdId: h.householdId, childName: 'Kim', ...consent() },
          profileDeletedAt: new Date(deletedAt),
        }),
      );
      return h.householdId;
    };
    const through = await detached('2027-10-08T08:00:00Z');
    const on = await detached('2028-02-29T08:00:00Z');
    // 365 days after the first.
    await deleteExpiredConsents(at('2028-10-07T09:00:00Z'));
    expect(await kept(through)).toEqual(['Kim']);
    await deleteExpiredConsents(at('2028-10-08T09:00:00Z'));
    expect(await kept(through)).toEqual([]);
    await deleteExpiredConsents(at('2029-02-28T23:00:00Z'));
    expect(await kept(on)).toEqual(['Kim']);
    await deleteExpiredConsents(at('2029-03-01T00:00:00Z'));
    expect(await kept(on)).toEqual([]);
  });

  /** Deletes `account`, of a child in no household any more, on `h`'s clock. */
  const deleteChildsAccount = async (h: PlannedHousehold, account: string) => {
    const holdAccount = async (tx: Transaction) => {
      await tx.select().from(accounts).where(eq(accounts.id, account)).for('update');
      return 'held' as const;
    };
    const context = {
      ...{ db, clock: h.clock, queue: idleQueue },
      ...{ account, recentSignIn: true, holdAccount },
    };
    const input = { shownAs: 'former member', expected: '', shownAgain: 2 };
    expect(await deleteAccount(context, input)).toEqual({ ok: true });
  };

  for (const [how, deleteProfileOf] of [
    [
      'an inactive household is deleted',
      async (h: PlannedHousehold) => {
        await h.inIt(async (tx) => {
          await tx.update(households).set({ lastOpenedOn: '2024-10-08' });
          await tx
            .update(members)
            .set({ deletionDay: '2026-10-08' })
            .where(eq(members.id, h.robin));
        });
        const context = { db, clock: h.clock, queue: idleQueue, logger: recordingLogger() };
        await deleteInactiveHouseholds(context);
      },
    ],
    [
      'the name of a former member goes',
      async (h: PlannedHousehold, child: string) => {
        // Their account was unlinked before a head removed them.
        await h.inIt((tx) =>
          tx
            .update(members)
            .set({ leftAt: new Date('2026-10-07T08:00:00Z'), hadAccount: true })
            .where(eq(members.id, child)),
        );
        await deleteFormerNames({ db, clock: h.clock, logger: recordingLogger() });
      },
    ],
  ] as const) {
    it(`starts the year with the child’s account, if that goes last, after ${how}`, async () => {
      const { h, children } = await household('Kim');
      const [child = ''] = children;
      const [account] = await db
        .insert(accounts)
        .values({
          ...{ name: 'Kim', email: `${crypto.randomUUID()}@example.org`, culture: 'en-BE' },
          birthDate: '2016-03-01',
        })
        .returning({ id: accounts.id });
      if (!account) throw new Error('No account');
      await h.inIt((tx) => tx.update(parentalConsents).set({ childAccountId: account.id }));
      await deleteProfileOf(h, child);
      expect(await kept(h.householdId)).toEqual(['Kim']);

      // Two years on, the child still has their account. Then it is deleted.
      await deleteExpiredConsents(at('2028-10-08T08:00:00Z'));
      expect(await kept(h.householdId)).toEqual(['Kim']);
      h.clock.advance(h.clock.now().until('2028-10-08T08:00:00Z'));
      await deleteChildsAccount(h, account.id);
      await deleteExpiredConsents(at('2029-10-08T08:00:00Z'));
      expect(await kept(h.householdId)).toEqual(['Kim']);
      await deleteExpiredConsents(at('2029-10-08T08:00:01Z'));
      expect(await kept(h.householdId)).toEqual([]);
    });
  }

  it('starts the year with the profile, if the child’s account went before', async () => {
    const { h, children } = await household('Kim');
    const [account] = await db
      .insert(accounts)
      .values({ name: 'Kim', email: `${crypto.randomUUID()}@example.org`, culture: 'en-BE' })
      .returning({ id: accounts.id });
    if (!account) throw new Error('No account');
    await h.inIt((tx) => tx.update(parentalConsents).set({ childAccountId: account.id }));
    await deleteChildsAccount(h, account.id);
    await deleteExpiredConsents(at('2046-10-08T08:00:00Z'));
    expect(await kept(h.householdId)).toEqual([null]);
    h.clock.advance({ hours: 24 });
    const head = { ...h.head, recentSignIn: true };
    expect(await deleteProfile(head, { member: children[0] })).toEqual({ ok: true });
    await deleteExpiredConsents(at('2027-10-09T08:00:00Z'));
    expect(await kept(h.householdId)).toEqual(['Kim']);
    await deleteExpiredConsents(at('2027-10-09T08:00:01Z'));
    expect(await kept(h.householdId)).toEqual([]);
  });

  it('finds those that outlive their household', async () => {
    const householdId = crypto.randomUUID();
    await inHousehold(db, householdId, (tx) =>
      tx.insert(parentalConsents).values({
        ...{ householdId, childName: 'Kim', ...consent() },
        profileDeletedAt: new Date('2026-10-08T08:00:00Z'),
      }),
    );
    await deleteExpiredConsents(at('2027-10-08T08:00:00Z'));
    expect(await kept(householdId)).toEqual(['Kim']);
    await deleteExpiredConsents(at('2027-10-09T08:00:00Z'));
    expect(await kept(householdId)).toEqual([]);
  });

  it('goes on to the others after an error in one household, logs it, and fails at the end (CODE-3)', async () => {
    const all = [await household('Kim'), await household('Kim'), await household('Kim')];
    for (const { children, remove } of all) await remove(children[0]);
    const [one = '', two = '', three = ''] = all.map(({ h }) => h.householdId);
    // Whichever comes first, one that fails comes before another.
    const failing = [one, two];
    await owner.execute(
      sql.raw(`
        create function refuse_deletion() returns trigger language plpgsql as $$ begin
          if old.household_id in ('${failing.join("', '")}') then raise 'Not deleted.'; end if;
          return old;
        end $$;
        create trigger refuse_deletion before delete on parental_consents
          for each row execute function refuse_deletion();`),
    );
    const context = at('2027-10-09T08:00:00Z');
    try {
      await expect(deleteExpiredConsents(context)).rejects.toThrow(
        /^expired-consents\.failed: 2 of \d+ households$/,
      );
    } finally {
      await owner.execute(sql`drop function refuse_deletion cascade`);
    }
    expect(await kept(three)).toEqual([]);
    expect(await kept(one)).toEqual(['Kim']);
    expect(context.logger.lines.map(({ level, event }) => [level, event])).toEqual([
      ['error', 'expired-consents.failed'],
      ['error', 'expired-consents.failed'],
    ]);
    expect(new Set(context.logger.lines.map(({ fields }) => fields.household))).toEqual(
      new Set(failing),
    );
  });
});
