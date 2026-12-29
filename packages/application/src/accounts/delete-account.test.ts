import {
  accountGuardians,
  accounts,
  activityLog,
  assignments,
  comparisons,
  households,
  ledgerEntries,
  members,
  notifications,
  parentalConsents,
  passkeys,
  profileGuardians,
  sessions,
  suspensions,
  tasks,
  type Database,
  type Transaction,
} from '@householdr/db';
import { idleQueue, startTestQueue, testDatabase } from '@householdr/db/testing';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completeOccurrence } from '../completions/complete-occurrence';
import { deleteProfile } from '../households/delete-profile';
import { removeMember } from '../households/remove-member';
import { acceptInvitation } from '../households/invitations';
import { leaveHousehold } from '../households/leave';
import { inviteAgain, unlinkAccount } from '../households/unlink-account';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { planningOf } from '../plans/planning';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { lockWaits, managedTestAccount, settableClock } from '../testing';
import { accountDeletionOf, deleteAccount } from './delete-account';

// Deleting one's own account (ADR-0010 §10, ADR-0012 §6, ADR-0018 §2, with their clarifications),
// on a real database (TEST-11). Invented data (TEST-8).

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

const clock = settableClock(Temporal.Instant.from('2026-10-09T08:00:00Z'));
const week = '2026-10-05';

/** Ash Lane with this week's plan published, so its members have history: Robin's and Alex's. */
const published = async () => {
  const h = await plannedHousehold(db, { started: week, startedNow: true });
  await h.task('Dishes', 20, 'daily', '2026-10-08');
  const drafted = await draftPlan(h.head, { week });
  if (!drafted.ok) throw new Error('Not drafted');
  const plan = await h.plan(week);
  await publishPlan(h.head, { week, version: plan?.version });
  return h;
};

/** The account of member `id` of `h`. */
const accountOf = async (h: PlannedHousehold, id: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ account: members.accountId }).from(members).where(eq(members.id, id)),
  );
  if (!row?.account) throw new Error('No account');
  return row.account;
};

/** Adds a member to `h`: an adult with `account`, or a child. */
const add = async (h: PlannedHousehold, name: string, account: string | null, child = false) => {
  const [row] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values({
        householdId: h.householdId,
        name,
        role: child ? 'child' : 'adult',
        birthDate: child ? '2016-03-01' : null,
        accountId: account,
        joinedAt: new Date('2026-10-02T00:00:00Z'),
      })
      .returning({ id: members.id }),
  );
  if (!row) throw new Error('No member');
  return row.id;
};

/** Makes `account` a guardian of child `memberId` of `h`, who consented too if `consents`. */
const guards = (h: PlannedHousehold, memberId: string, account: string, consents = false) =>
  h.inIt(async (tx) => {
    const child = { householdId: h.householdId, memberId };
    await tx.insert(profileGuardians).values({ ...child, accountId: account });
    if (!consents) return;
    await tx.insert(parentalConsents).values({
      ...child,
      givenBy: account,
      givenAt: new Date('2026-10-08T08:00:00Z'),
      text: 'I agree.',
      language: 'en',
    });
  });

const contextOf = (account: string, recentSignIn = true) => ({
  db,
  clock,
  queue: idleQueue,
  account,
  recentSignIn,
  // As the authentication package holds it, but for what waits to be sent.
  holdAccount: async (tx: Transaction): Promise<'held' | 'gone' | 'signed-out'> => {
    const held = await tx.select().from(accounts).where(eq(accounts.id, account)).for('update');
    return held.length > 0 ? 'held' : 'gone';
  },
});

/** What the page says deleting `account` does. */
const pageOf = async (account: string) => {
  const result = await accountDeletionOf(contextOf(account));
  if (!result.ok) throw new Error(result.error);
  return result;
};

/** Deletes `account` from a page opened just before. */
const erase = async (account: string, shownAs = 'former member') =>
  deleteAccount(contextOf(account), { shownAs, expected: (await pageOf(account)).expected });

const exists = async (account: string) =>
  (await db.select().from(accounts).where(eq(accounts.id, account))).length > 0;

/** The current members of `h`, by name. */
const current = async (h: PlannedHousehold) =>
  (
    await h.inIt((tx) =>
      tx
        .select({ name: members.name, role: members.role })
        .from(members)
        .where(isNull(members.leftAt)),
    )
  ).sort((a, b) => a.name.localeCompare(b.name));

const memberOf = async (h: PlannedHousehold, id: string) => {
  const [row] = await h.inIt((tx) => tx.select().from(members).where(eq(members.id, id)));
  return row;
};

const closedAt = async (h: PlannedHousehold) =>
  (await h.inIt((tx) => tx.select({ closedAt: households.closedAt }).from(households)))[0]
    ?.closedAt;

describe('deleteAccount (ADR-0010 §10, clarification)', () => {
  it('ends its memberships in every household as leaving does, and the account with them', async () => {
    const [ash, birch] = [await published(), await published()];
    const alex = await accountOf(ash, ash.alex);
    const there = await add(birch, 'Lex', alex);
    await birch.inIt((tx) =>
      tx.insert(ledgerEntries).values({
        householdId: birch.householdId,
        memberId: there,
        kind: 'settlement',
        week,
        change: 5,
        at: new Date('2026-10-08T08:00:00Z'),
      }),
    );
    const logged = await ash.inIt((tx) => tx.select().from(activityLog).orderBy(activityLog.id));
    expect(await erase(alex, 'name')).toEqual({ ok: true });
    expect(await exists(alex)).toBe(false);
    // One choice of name for all, and no link left to an account.
    for (const [h, id] of [
      [ash, ash.alex],
      [birch, there],
    ] as const) {
      expect(await memberOf(h, id)).toMatchObject({
        leftAt: new Date('2026-10-09T08:00:00Z'),
        accountId: null,
        formerAccountId: null,
        showsName: true,
      });
      // Only the head is told, in the app, and nothing is logged (ADR-0014 §2, ADR-0018 §8).
      const told = await h.inIt((tx) =>
        tx.select().from(notifications).where(eq(notifications.subjectId, id)),
      );
      expect(told).toMatchObject([
        { memberId: h.robin, kind: 'membership.ended', pushAfter: null, emailAfter: null },
      ]);
    }
    expect(await ash.inIt((tx) => tx.select().from(activityLog).orderBy(activityLog.id))).toEqual(
      logged,
    );
    // The household's records stay (ADR-0012 §6).
    expect(await birch.inIt((tx) => tx.select().from(ledgerEntries))).toHaveLength(1);
  });

  it('shows them as “Former member” unless they choose their name, and keeps earlier choices', async () => {
    const [ash, birch] = [await published(), await published()];
    const alex = await accountOf(ash, ash.alex);
    const there = await add(birch, 'Lex', alex);
    await completeOccurrence(ash.adult, {
      occurrence: (await ash.plan(week))?.rows[0]?.occurrence,
      doers: [ash.alex],
    });
    expect(await leaveHousehold(ash.adult, { shownAs: 'name' })).toEqual({ ok: true });
    await birch.inIt((tx) =>
      tx.insert(ledgerEntries).values({
        householdId: birch.householdId,
        memberId: there,
        kind: 'settlement',
        week,
        change: 5,
        at: new Date('2026-10-08T08:00:00Z'),
      }),
    );
    expect(await erase(alex)).toEqual({ ok: true });
    expect(await memberOf(ash, ash.alex)).toMatchObject({
      ...{ name: 'Alex', showsName: true, formerAccountId: null },
    });
    expect(await memberOf(birch, there)).toMatchObject({ showsName: false });
  });

  it('deletes the name wherever they show as “Former member”, at once (ADR-0012 §5, clarification)', async () => {
    const [ash, birch] = [await published(), await published()];
    const alex = await accountOf(ash, ash.alex);
    const there = await add(birch, 'Lex', alex);
    await birch.inIt((tx) =>
      tx.insert(ledgerEntries).values({
        householdId: birch.householdId,
        memberId: there,
        kind: 'settlement',
        week,
        change: 5,
        at: new Date('2026-10-08T08:00:00Z'),
      }),
    );
    // One household they left before, and one they are in.
    expect(await leaveHousehold(ash.adult, { shownAs: 'former member' })).toEqual({ ok: true });
    expect(await memberOf(ash, ash.alex)).toMatchObject({ name: 'Alex', formerAccountId: alex });
    expect(await erase(alex)).toEqual({ ok: true });
    expect(await memberOf(ash, ash.alex)).toMatchObject({ name: '', showsName: false });
    expect(await memberOf(birch, there)).toMatchObject({ name: '', showsName: false });
  });

  it('leaves it known that they had an account, so no head deletes their profile (ADR-0012 §6)', async () => {
    const [ash, birch] = [await published(), await published()];
    const alex = await accountOf(ash, ash.alex);
    const there = await add(birch, 'Lex', alex);
    // One household they left before, and one they are in.
    const leaving = { ...ash.adult, recentSignIn: true };
    expect(await leaveHousehold(leaving, { shownAs: 'name' })).toMatchObject({ ok: true });
    expect(await erase(alex, 'name')).toEqual({ ok: true });
    for (const [h, id] of [
      [ash, ash.alex],
      [birch, there],
    ] as const) {
      expect(await memberOf(h, id)).toMatchObject({ formerAccountId: null, hadAccount: true });
      const head = { ...h.head, recentSignIn: true };
      expect(await deleteProfile(head, { member: id })).toEqual({ ok: false, error: 'not-found' });
    }
  });

  it('passes the last head’s role to someone suspended if nobody else is left, as its page says', async () => {
    const h = await published();
    const [robin, alex] = [await accountOf(h, h.robin), await accountOf(h, h.alex)];
    await db.insert(suspensions).values({
      ...{ accountId: alex, reason: 'taken-over', caseNumber: '2026-1' },
      suspendedAt: new Date('2026-10-09T07:00:00Z'),
    });
    expect((await pageOf(robin)).households).toMatchObject([{ closes: false, nextHead: 'Alex' }]);
    expect(await erase(robin)).toEqual({ ok: true });
    expect(await current(h)).toEqual([{ name: 'Alex', role: 'head' }]);
    expect(await closedAt(h)).toBeNull();
  });

  it('passes the last head’s role by the rule, and closes a household nobody else can head', async () => {
    const [ash, birch] = [await published(), await published()];
    const robin = await accountOf(ash, ash.robin);
    // Robin is Birch's only adult with an account too.
    await birch.inIt((tx) =>
      tx.update(members).set({ accountId: null }).where(eq(members.id, birch.robin)),
    );
    await birch.inIt((tx) =>
      tx.update(members).set({ accountId: null }).where(eq(members.id, birch.alex)),
    );
    await birch.inIt((tx) =>
      tx.update(members).set({ accountId: robin }).where(eq(members.id, birch.robin)),
    );
    await birch.inIt((tx) => tx.update(households).set({ name: 'Birch Row' }));
    expect(await pageOf(robin)).toMatchObject({
      households: [
        { household: 'Ash Lane', closes: false, nextHead: 'Alex' },
        { household: 'Birch Row', closes: true, nextHead: null },
      ],
      children: [],
      confirm: false,
    });
    expect(await erase(robin)).toEqual({ ok: true });
    expect(await current(ash)).toEqual([{ name: 'Alex', role: 'head' }]);
    expect(await closedAt(ash)).toBeNull();
    expect(await closedAt(birch)).toEqual(new Date('2026-10-09T08:00:00Z'));
  });

  it('ends its guardianships, and keeps the consents it gave with who gave them', async () => {
    const [ash, birch] = [await published(), await published()];
    const alex = await accountOf(ash, ash.alex);
    const [email] = await db
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.id, alex));
    const kim = await add(ash, 'Kim', null, true);
    const jo = await add(ash, 'Jo', null, true);
    // Alex isn't in Birch, where they still guard a child.
    const sam = await add(birch, 'Sam', null, true);
    await guards(ash, kim, alex, true);
    await guards(ash, jo, alex);
    await guards(ash, jo, await accountOf(ash, ash.robin));
    await guards(birch, sam, alex, true);
    // Jo keeps a guardian; Sam's name isn't Alex's to see (ADR-0018 §6).
    expect((await pageOf(alex)).children).toEqual([
      { name: 'Kim', household: 'Ash Lane' },
      { name: null, household: null },
    ]);
    expect((await pageOf(alex)).agreed).toBe(true);
    expect((await pageOf(await accountOf(ash, ash.robin))).agreed).toBe(false);
    expect(await erase(alex)).toEqual({ ok: true });
    const guardians = await ash.inIt((tx) => tx.select().from(profileGuardians));
    expect(guardians).toMatchObject([{ memberId: jo }]);
    expect(await birch.inIt((tx) => tx.select().from(profileGuardians))).toEqual([]);
    for (const [h, child] of [
      [ash, kim],
      [birch, sam],
    ] as const) {
      expect(await h.inIt((tx) => tx.select().from(parentalConsents))).toMatchObject([
        {
          memberId: child,
          givenBy: null,
          giverName: 'alex',
          giverEmail: email?.email,
          // Its year doesn't start with this (ADR-0012 §5, clarification).
          profileDeletedAt: null,
        },
      ]);
    }
  });

  it('leaves a profile it was unlinked from as it is, and ends its guardianships (ADR-0030 §3)', async () => {
    const h = await published();
    const alex = await accountOf(h, h.alex);
    await guards(h, await add(h, 'Kim', null, true), alex, true);
    const head = { ...h.head, queue, recentSignIn: true };
    expect(await unlinkAccount(head, { member: h.alex })).toEqual({ ok: true });
    const unlinked = await memberOf(h, h.alex);
    expect(unlinked).toMatchObject({ leftAt: null, accountId: null, hadAccount: true });
    expect(await pageOf(alex)).toMatchObject({
      households: [],
      children: [{ name: null, household: null }],
    });
    expect(await erase(alex)).toEqual({ ok: true });
    expect(await exists(alex)).toBe(false);
    expect(await memberOf(h, h.alex)).toEqual(unlinked);
    expect(await h.inIt((tx) => tx.select().from(profileGuardians))).toEqual([]);
  });

  it('ends the membership of someone invited again too, and the link they were sent', async () => {
    const h = await published();
    const alex = await accountOf(h, h.alex);
    const head = { ...h.head, queue, recentSignIn: true };
    const invited = await inviteAgain(head, { member: h.alex });
    if (!invited.ok) throw new Error(invited.error);
    expect(await erase(alex)).toEqual({ ok: true });
    expect(await memberOf(h, h.alex)).toMatchObject({ accountId: null, formerAccountId: null });
    const elsewhere = await published();
    const accepting = await accountOf(elsewhere, elsewhere.alex);
    await db.update(accounts).set({ emailVerified: true }).where(eq(accounts.id, accepting));
    expect(await acceptInvitation({ db, clock, queue }, accepting, invited.token)).toEqual({
      ok: false,
      error: 'expired',
    });
  });

  it('isn’t stopped by an account without a name', async () => {
    const h = await published();
    const alex = await accountOf(h, h.alex);
    await guards(h, await add(h, 'Kim', null, true), alex, true);
    await db.update(accounts).set({ name: '' }).where(eq(accounts.id, alex));
    expect(await erase(alex)).toEqual({ ok: true });
  });

  it('deletes their own notifications, also in a household they had left', async () => {
    const [ash, birch] = [await published(), await published()];
    const alex = await accountOf(ash, ash.alex);
    const there = await add(birch, 'Lex', alex);
    for (const [h, memberId] of [
      [ash, ash.alex],
      [birch, there],
    ] as const) {
      await h.inIt((tx) =>
        tx.insert(notifications).values({
          householdId: h.householdId,
          memberId,
          kind: 'membership.ended',
          at: new Date('2026-10-08T08:00:00Z'),
        }),
      );
    }
    await leaveHousehold(ash.adult, { shownAs: 'name' });
    expect(await erase(alex)).toEqual({ ok: true });
    for (const [h, memberId] of [
      [ash, ash.alex],
      [birch, there],
    ] as const) {
      const left = await h.inIt((tx) =>
        tx.select().from(notifications).where(eq(notifications.memberId, memberId)),
      );
      expect(left).toEqual([]);
    }
  });

  it('changes nothing at all when it does something else by now than the page said', async () => {
    const [ash, birch] = [await published(), await published()];
    const robin = await accountOf(ash, ash.robin);
    await add(birch, 'Rob', robin);
    const { expected } = await pageOf(robin);
    // Alex, who would have become head, leaves: Ash Lane would close.
    expect(await leaveHousehold(ash.adult, { shownAs: 'name' })).toEqual({ ok: true });
    const input = { shownAs: 'name', expected };
    expect(await deleteAccount(contextOf(robin), input)).toEqual({ ok: false, error: 'changed' });
    expect(await exists(robin)).toBe(true);
    expect(await current(ash)).toEqual([{ name: 'Robin', role: 'head' }]);
    expect((await current(birch)).map(({ name }) => name)).toContain('Rob');
    expect(await closedAt(ash)).toBeNull();
    // On one line, or a form sends it otherwise than it was given, and without anyone's id.
    expect((await pageOf(robin)).expected).toMatch(/^[\w-]{43}$/);
    // From the page as it is shown again, it goes through.
    expect(await erase(robin)).toEqual({ ok: true });
    expect(await closedAt(ash)).toBeInstanceOf(Date);
  });

  it('changes nothing when a child lost their other guardian since', async () => {
    const h = await published();
    const alex = await accountOf(h, h.alex);
    const robin = await accountOf(h, h.robin);
    const kim = await add(h, 'Kim', null, true);
    await guards(h, kim, alex);
    await guards(h, kim, robin);
    const { expected, children } = await pageOf(alex);
    expect(children).toEqual([]);
    await h.inIt((tx) => tx.delete(profileGuardians).where(eq(profileGuardians.accountId, robin)));
    expect(await deleteAccount(contextOf(alex), { shownAs: 'name', expected })).toEqual({
      ok: false,
      error: 'changed',
    });
    expect(await h.inIt((tx) => tx.select().from(profileGuardians))).toHaveLength(1);
  });

  it('counts every child whose account only they guard, each once (ADR-0010 §9)', async () => {
    const h = await published();
    const [alex, robin] = [await accountOf(h, h.alex), await accountOf(h, h.robin)];
    // Kim has a profile here with their account, Mia an account without one, and Robin guards one too.
    const kims = await managedTestAccount(db, { guardians: [alex] });
    const kim = await add(h, 'Kim', kims, true);
    await guards(h, kim, alex);
    const mia = await managedTestAccount(db, { guardians: [alex] });
    await managedTestAccount(db, { guardians: [alex, robin] });
    await managedTestAccount(db, { guardians: [robin] });
    expect((await pageOf(alex)).children).toEqual([
      { name: 'Kim', household: 'Ash Lane' },
      { name: 'Mia', household: null },
    ]);
    expect(await erase(alex)).toEqual({ ok: true });
    expect(await exists(mia)).toBe(true);
  });

  it('counts a child who was removed from the household once too', async () => {
    const h = await published();
    const alex = await accountOf(h, h.alex);
    const kims = await managedTestAccount(db, { guardians: [alex] });
    const kim = await add(h, 'Kim', kims, true);
    await guards(h, kim, alex);
    const head = { ...h.head, queue, recentSignIn: true };
    // In the published week, so the household keeps the profile.
    await h.inIt((tx) =>
      tx.update(assignments).set({ memberId: kim }).where(eq(assignments.memberId, h.robin)),
    );
    expect(await removeMember(head, { member: kim })).toEqual({ ok: true });
    expect(await memberOf(h, kim)).toMatchObject({ accountId: null, formerAccountId: kims });
    expect((await pageOf(alex)).children).toEqual([{ name: 'Kim', household: 'Ash Lane' }]);
  });

  it('changes nothing when a child’s account lost its other guardian since', async () => {
    const h = await published();
    const [alex, robin] = [await accountOf(h, h.alex), await accountOf(h, h.robin)];
    const mia = await managedTestAccount(db, { guardians: [alex, robin] });
    const { expected, children } = await pageOf(alex);
    expect(children).toEqual([]);
    await db
      .delete(accountGuardians)
      .where(and(eq(accountGuardians.childId, mia), eq(accountGuardians.guardianId, robin)));
    expect(await deleteAccount(contextOf(alex), { shownAs: 'name', expected })).toEqual({
      ok: false,
      error: 'changed',
    });
    expect(await exists(alex)).toBe(true);
  });

  it('changes nothing when they join a household while it is being deleted', async () => {
    const [ash, birch] = [await published(), await published()];
    const alex = await accountOf(ash, ash.alex);
    const context = contextOf(alex);
    const joining = {
      ...context,
      holdAccount: async (tx: Transaction) => {
        await add(birch, 'Lex', alex);
        return context.holdAccount(tx);
      },
    };
    const { expected } = await pageOf(alex);
    expect(await deleteAccount(joining, { shownAs: 'name', expected })).toEqual({
      ok: false,
      error: 'changed',
    });
    expect((await current(ash)).map(({ name }) => name)).toEqual(['Alex', 'Robin']);
    expect((await current(birch)).map(({ name }) => name)).toContain('Lex');
  });

  it('goes through whatever changed once the page was shown again twice (ADR-0018 §2)', async () => {
    const [ash, birch] = [await published(), await published()];
    const alex = await accountOf(ash, ash.alex);
    const context = contextOf(alex);
    const input = { shownAs: 'name', expected: 'something else' };
    for (const shownAgain of [0, 1]) {
      const result = await deleteAccount(context, { ...input, shownAgain });
      expect(result).toEqual({ ok: false, error: 'changed' });
    }
    // Also from a household they join at that moment.
    let joined = false;
    const joining = {
      ...context,
      holdAccount: async (tx: Transaction) => {
        if (!joined) await add(birch, 'Lex', alex);
        joined = true;
        return context.holdAccount(tx);
      },
    };
    expect(await deleteAccount(joining, { ...input, shownAgain: 2 })).toEqual({ ok: true });
    expect(await exists(alex)).toBe(false);
    expect((await current(ash)).map(({ name }) => name)).toEqual(['Robin']);
    expect((await current(birch)).map(({ name }) => name)).toEqual(['Alex', 'Robin']);
  });

  it('goes through twice when it is sent twice at once (CODE-19)', async () => {
    const h = await published();
    const alex = await accountOf(h, h.alex);
    const input = { shownAs: 'name', expected: (await pageOf(alex)).expected };
    const both = await Promise.all([
      deleteAccount(contextOf(alex), input),
      deleteAccount(contextOf(alex), input),
    ]);
    expect(both).toEqual([{ ok: true }, { ok: true }]);
    expect(await exists(alex)).toBe(false);
  });

  it('goes through all the same when the database gives up on it for others', async () => {
    const h = await published();
    const alex = await accountOf(h, h.alex);
    const context = contextOf(alex);
    const { expected } = await pageOf(alex);
    /** Fails as the database does with `code`, after the households, the first `times` times. */
    const failing = (code: string, times: number) => {
      let left = times;
      return {
        ...context,
        holdAccount: async (tx: Transaction) => {
          left -= 1;
          if (left < 0) return context.holdAccount(tx);
          await tx.execute(
            sql.raw(`do $$ begin raise exception using errcode = '${code}'; end $$`),
          );
          return 'held' as const;
        },
      };
    };
    const input = { shownAs: 'name', expected };
    // Not for ever, nor for what would fail again.
    await expect(deleteAccount(failing('40P01', 5), input)).rejects.toThrow();
    await expect(deleteAccount(failing('23505', 1), input)).rejects.toThrow();
    expect((await current(h)).map(({ name }) => name)).toEqual(['Alex', 'Robin']);
    expect(await deleteAccount(failing('40P01', 1), input)).toEqual({ ok: true });
    expect(await exists(alex)).toBe(false);
    expect((await current(h)).map(({ name }) => name)).toEqual(['Robin']);
  });

  it('isn’t stopped by a household that is deleted at the same moment', async () => {
    const [ash, birch] = [await published(), await published()];
    const alex = await accountOf(ash, ash.alex);
    await add(birch, 'Lex', alex);
    await leaveHousehold(ash.adult, { shownAs: 'name' });
    const { expected } = await pageOf(alex);
    let deleting: ReturnType<typeof deleteAccount> | undefined;
    await ash.inIt(async (tx) => {
      await tx.delete(households);
      deleting = deleteAccount(contextOf(alex), { shownAs: 'name', expected });
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
    });
    expect(await deleting).toEqual({ ok: true });
    expect(await exists(alex)).toBe(false);
  });

  it('lets two members of the same households delete theirs at once', async () => {
    const [ash, birch] = [await published(), await published()];
    const [robin, alex] = [await accountOf(ash, ash.robin), await accountOf(ash, ash.alex)];
    await add(birch, 'Rob', robin);
    await add(birch, 'Lex', alex);
    const [first, second] = [await pageOf(robin), await pageOf(alex)];
    const results = await Promise.all([
      deleteAccount(contextOf(robin), { shownAs: 'name', expected: first.expected }),
      deleteAccount(contextOf(alex), { shownAs: 'name', expected: second.expected }),
    ]);
    // Whoever comes second finds that Ash Lane now closes, or passes to them.
    expect(results.filter(({ ok }) => ok)).toHaveLength(1);
    expect(results).toContainEqual({ ok: false, error: 'changed' });
    // From a fresh page, theirs goes through too.
    const last = (await exists(robin)) ? robin : alex;
    expect(await erase(last)).toEqual({ ok: true });
    expect([await exists(robin), await exists(alex)]).toEqual([false, false]);
    expect(await closedAt(ash)).toBeInstanceOf(Date);
  });

  it('goes through while a week is drafted, or published, and leaves nobody’s work to them', async () => {
    const h = await published();
    const alex = await accountOf(h, h.alex);
    const { expected } = await pageOf(alex);
    const next = '2026-10-12';
    const other = await published();
    const lex = await accountOf(other, other.alex);
    const drafted = await draftPlan(other.head, { week: next });
    if (!drafted.ok) throw new Error('Not drafted');
    const version = (await other.plan(next))?.version;
    const cases = [
      { of: h, account: alex, change: () => draftPlan(h.head, { week: next }) },
      {
        of: other,
        account: lex,
        change: () => publishPlan(other.head, { week: next, version }),
      },
    ];
    for (const { of, account, change } of cases) {
      const said = of === h ? expected : (await pageOf(account)).expected;
      let both: Promise<[{ ok: boolean }, { ok: boolean }]> | undefined;
      // The household is held until both wait for it, the plan's change first.
      await of.inIt(async (tx) => {
        await planningOf(tx, { lock: true });
        const changing = change();
        await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
        const deleting = deleteAccount(contextOf(account), { shownAs: 'name', expected: said });
        await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(2);
        both = Promise.all([changing, deleting]);
      });
      expect(await both).toMatchObject([{ ok: true }, { ok: true }]);
      const rows = (await of.plan(next))?.rows ?? [];
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.map(({ member }) => member)).not.toContain('Alex');
    }
  });

  it('changes nothing when the session that asked for it has ended since', async () => {
    const h = await published();
    const alex = await accountOf(h, h.alex);
    const { expected } = await pageOf(alex);
    const ended = { ...contextOf(alex), holdAccount: () => Promise.resolve('signed-out' as const) };
    expect(await deleteAccount(ended, { shownAs: 'name', expected })).toEqual({
      ok: false,
      error: 'signed-out',
    });
    expect(await exists(alex)).toBe(true);
    expect((await current(h)).map(({ name }) => name)).toContain('Alex');
  });

  it('needs a recent sign-in, and a way to be shown', async () => {
    const h = await published();
    const alex = await accountOf(h, h.alex);
    const { expected } = await pageOf(alex);
    expect(await accountDeletionOf(contextOf(alex, false))).toMatchObject({ confirm: true });
    expect(await deleteAccount(contextOf(alex, false), { shownAs: 'name', expected })).toEqual({
      ok: false,
      error: 'not-recent',
    });
    for (const input of [{ shownAs: 'nickname', expected }, { expected }, { shownAs: 'name' }]) {
      expect(await deleteAccount(contextOf(alex), input)).toEqual({ ok: false, error: 'invalid' });
    }
    expect(await exists(alex)).toBe(true);
  });

  it('deletes an account in no household', async () => {
    const [row] = await db
      .insert(accounts)
      .values({ name: 'Noor', email: `noor-${crypto.randomUUID()}@example.org`, culture: 'nl-BE' })
      .returning({ id: accounts.id });
    if (!row) throw new Error('No account');
    await db.insert(sessions).values({
      userId: row.id,
      token: crypto.randomUUID(),
      expiresAt: new Date('2026-11-09T08:00:00Z'),
    });
    expect(await pageOf(row.id)).toMatchObject({ households: [], children: [], agreed: false });
    expect(await erase(row.id)).toEqual({ ok: true });
    expect(await db.select().from(sessions).where(eq(sessions.userId, row.id))).toEqual([]);
  });
});

describe('deleting a child’s account (ADR-0010 §10, clarification, ADR-0033)', () => {
  /** A second factor for an adult, which a guardian needs (ADR-0010 §3). */
  const withPasskey = (userId: string) =>
    db.insert(passkeys).values({
      ...{ userId, publicKey: 'a-key', credentialID: userId, counter: 0 },
      ...{ deviceType: 'singleDevice', backedUp: false },
    });

  /** Mia in `h` with a managed account of `guardians`, whose profile Robin guards and agreed to. */
  const mia = async (h: PlannedHousehold, guardians: string[]) => {
    const account = await managedTestAccount(db, { guardians, birthDate: '2016-03-01' });
    const member = await add(h, 'Mia', account, true);
    await guards(h, member, await accountOf(h, h.robin), true);
    await h.inIt((tx) => tx.update(parentalConsents).set({ childAccountId: account }));
    return { account, member };
  };

  const byGuardian = (guardian: string, account: string) => ({ ...contextOf(account), guardian });

  const page = async (context: Parameters<typeof accountDeletionOf>[0]) => {
    const result = await accountDeletionOf(context);
    if (!result.ok) throw new Error(result.error);
    return result;
  };

  const eraseFor = async (guardian: string, account: string) => {
    const context = byGuardian(guardian, account);
    const { expected } = await page(context);
    return deleteAccount(context, { shownAs: 'former member', expected });
  };

  it('leaves the profile in the household, with its history, birth date, guardian and consent', async () => {
    const h = await published();
    const robin = await accountOf(h, h.robin);
    const { account, member } = await mia(h, [robin]);
    await h.inIt((tx) =>
      tx.update(assignments).set({ memberId: member }).where(eq(assignments.memberId, h.robin)),
    );
    const { householdId } = h;
    await h.inIt(async (tx) => {
      const [one, other] = await tx.select({ id: tasks.id }).from(tasks);
      const second = other?.id ?? (await h.task('Bins', 5, 'weekly', '2026-10-08'));
      await tx.insert(comparisons).values({
        ...{ householdId, memberId: member, answeredAt: new Date() },
        ...{ harderTaskId: one?.id ?? '', easierTaskId: second },
      });
      await tx.insert(notifications).values({
        ...{ householdId, memberId: member, kind: 'plan.published', week, at: new Date() },
      });
    });
    const plan = (await h.plan(week))?.rows;
    const logged = await h.inIt((tx) => tx.select().from(activityLog).orderBy(activityLog.id));
    expect(await page(byGuardian(robin, account))).toMatchObject({
      households: [],
      profiles: [{ household: 'Ash Lane', unguarded: false }],
      unguardedElsewhere: false,
      children: [],
    });
    expect(await eraseFor(robin, account)).toEqual({ ok: true });
    expect(await exists(account)).toBe(false);
    expect(await memberOf(h, member)).toMatchObject({
      ...{ name: 'Mia', role: 'child', birthDate: '2016-03-01', leftAt: null },
      ...{ accountId: null, formerAccountId: null, hadAccount: true },
    });
    expect((await h.plan(week))?.rows).toEqual(plan);
    // What was only the child's goes (ADR-0012 §6).
    const [answers, kept] = await h.inIt(async (tx) => [
      await tx.select().from(comparisons),
      await tx.select().from(notifications).where(eq(notifications.memberId, member)),
    ]);
    expect([answers, kept]).toEqual([[], []]);
    expect(await h.inIt((tx) => tx.select().from(profileGuardians))).toMatchObject([
      { memberId: member, accountId: robin },
    ]);
    // The record is the profile's again, so its year doesn't start.
    expect(await h.inIt((tx) => tx.select().from(parentalConsents))).toMatchObject([
      { memberId: member, childAccountId: null, givenBy: robin, profileDeletedAt: null },
    ]);
    // Not logged, and nobody is told (ADR-0018 §8).
    expect(await h.inIt((tx) => tx.select().from(activityLog).orderBy(activityLog.id))).toEqual(
      logged,
    );
    expect(await h.inIt((tx) => tx.select().from(notifications))).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ subjectId: member })]),
    );
  });

  it('empties the child’s former profiles at once, and no other child’s (ADR-0012 §5, clarification)', async () => {
    const h = await published();
    const [robin, alex] = [await accountOf(h, h.robin), await accountOf(h, h.alex)];
    const { account, member } = await mia(h, [robin]);
    const noa = await add(h, 'Noa', null, true);
    await h.inIt((tx) => tx.update(members).set({ hadAccount: true }).where(eq(members.id, noa)));
    const head = { ...h.head, queue, recentSignIn: true };
    for (const child of [member, noa]) {
      await guards(h, child, alex);
      expect(await removeMember(head, { member: child })).toEqual({ ok: true });
    }
    expect(await eraseFor(robin, account)).toEqual({ ok: true });
    expect(await memberOf(h, member)).toMatchObject({ name: '', birthDate: null });
    expect(await memberOf(h, noa)).toMatchObject({ name: 'Noa', birthDate: '2016-03-01' });
  });

  it('is refused to anyone but its sole guardian with two factors, not in a recovery’s wait', async () => {
    const [h, other] = [await published(), await published()];
    const [robin, alex] = [await accountOf(h, h.robin), await accountOf(h, h.alex)];
    const stranger = await accountOf(other, other.robin);
    const { account } = await mia(h, [robin]);
    const refused = { ok: false, error: 'not-allowed' };
    const tries = async (guardian: string, expected: object, page = expected) => {
      const context = byGuardian(guardian, account);
      expect(await accountDeletionOf(context)).toEqual(page);
      const input = { shownAs: 'former member', expected: '', shownAgain: 2 };
      expect(await deleteAccount(context, input)).toEqual(expected);
      expect(await exists(account)).toBe(true);
    };
    await tries(alex, refused);
    await tries(stranger, refused);
    // Nor the child, while it is managed.
    expect(await accountDeletionOf(contextOf(account))).toEqual(refused);
    const waiting = { recoveredAt: new Date(), waitsUntil: new Date('2026-10-12T08:00:00Z') };
    await db.update(accounts).set(waiting).where(eq(accounts.id, robin));
    await tries(robin, refused);
    await db
      .update(accounts)
      .set({ recoveredAt: null, waitsUntil: null })
      .where(eq(accounts.id, robin));
    // Every guardian has a say (ADR-0033).
    await withPasskey(alex);
    await db.insert(accountGuardians).values({ childId: account, guardianId: alex });
    const guarded = { ok: false, error: 'guarded' };
    await tries(robin, guarded, { ...guarded, unguardedElsewhere: false });
    await tries(alex, guarded, { ...guarded, unguardedElsewhere: false });
    await db.delete(accountGuardians).where(eq(accountGuardians.guardianId, alex));
    // While the child's account is suspended, the operator does it (ADR-0018 §2).
    await db.insert(suspensions).values({
      ...{ accountId: account, reason: 'taken-over', caseNumber: '2026-2' },
      suspendedAt: new Date('2026-10-09T07:00:00Z'),
    });
    await tries(robin, { ok: false, error: 'suspended' });
    await db.delete(suspensions).where(eq(suspensions.accountId, account));
    // Nor without two factors (ADR-0010 §3).
    const keys = await db.delete(passkeys).where(eq(passkeys.userId, robin)).returning();
    await tries(robin, refused);
    await db.insert(passkeys).values(keys);
    // And a recent sign-in.
    const old = { ...byGuardian(robin, account), recentSignIn: false };
    expect(await accountDeletionOf(old)).toMatchObject({ ok: true, confirm: true });
    expect(await deleteAccount(old, { shownAs: 'former member', expected: '' })).toEqual({
      ok: false,
      error: 'not-recent',
    });
    expect(await eraseFor(robin, account)).toEqual({ ok: true });
  });

  it('is refused when a guardian joins, it is suspended or the child takes it over, at that moment', async () => {
    const h = await published();
    const [robin, alex] = [await accountOf(h, h.robin), await accountOf(h, h.alex)];
    const { account, member } = await mia(h, [robin]);
    const context = byGuardian(robin, account);
    const { expected } = await page(context);
    const during = (change: (tx: Transaction) => Promise<unknown>) => ({
      ...context,
      holdAccount: async (tx: Transaction) => {
        const held = await context.holdAccount(tx);
        await change(tx);
        return held;
      },
    });
    const input = { shownAs: 'former member', expected };
    const joining = during((tx) =>
      tx.insert(accountGuardians).values({ childId: account, guardianId: alex }),
    );
    expect(await deleteAccount(joining, input)).toEqual({ ok: false, error: 'guarded' });
    const suspending = during((tx) =>
      tx.insert(suspensions).values({
        ...{ accountId: account, reason: 'taken-over', caseNumber: '2026-3' },
        suspendedAt: new Date('2026-10-09T07:00:00Z'),
      }),
    );
    expect(await deleteAccount(suspending, input)).toEqual({ ok: false, error: 'suspended' });
    const taking = during(async (tx) => {
      await tx.delete(accountGuardians).where(eq(accountGuardians.childId, account));
      const own = { managed: false, email: `mia-${account}@example.org` };
      await tx.update(accounts).set(own).where(eq(accounts.id, account));
    });
    expect(await deleteAccount(taking, input)).toEqual({ ok: false, error: 'not-allowed' });
    expect(await memberOf(h, member)).toMatchObject({ accountId: account });
  });

  it('tells a guardian of other households only whether one is left without a guardian', async () => {
    const [ash, birch, cedar] = [await published(), await published(), await published()];
    const robin = await accountOf(ash, ash.robin);
    const { account } = await mia(ash, [robin]);
    const inBirch = await add(birch, 'Mia', account, true);
    const inCedar = await add(cedar, 'Mia', account, true);
    await guards(birch, inBirch, await accountOf(birch, birch.robin));
    const leaver = await accountOf(cedar, cedar.robin);
    await guards(cedar, inCedar, leaver);
    // Two households they aren't in, both with a guardian.
    const before = await page(byGuardian(robin, account));
    expect(before).toMatchObject({
      profiles: [{ household: 'Ash Lane', unguarded: false }],
      unguardedElsewhere: false,
    });
    await cedar.inIt((tx) => tx.delete(profileGuardians));
    // The page is shown again, and says so once, for all of them.
    const { expected } = before;
    expect(
      await deleteAccount(byGuardian(robin, account), { shownAs: 'former member', expected }),
    ).toEqual({ ok: false, error: 'changed' });
    expect(await page(byGuardian(robin, account))).toMatchObject({
      profiles: [{ household: 'Ash Lane', unguarded: false }],
      unguardedElsewhere: true,
    });
    expect(await eraseFor(robin, account)).toEqual({ ok: true });
    expect(await memberOf(cedar, inCedar)).toMatchObject({ leftAt: null, accountId: null });
    // Nobody guards a profile in a household they aren't in because of it.
    expect(await cedar.inIt((tx) => tx.select().from(profileGuardians))).toEqual([]);
    expect(await birch.inIt((tx) => tx.select().from(profileGuardians))).toHaveLength(1);
  });

  it.each(['their guardian', 'the operator'])(
    'by %s, keeps each of its guardians guarding the profile where they are a member (ADR-0010 §10)',
    async (who) => {
      const h = await published();
      const [robin, alex] = [await accountOf(h, h.robin), await accountOf(h, h.alex)];
      await withPasskey(alex);
      const operator = who === 'the operator';
      // Alex guards the account but not yet the profile, which Robin does.
      const { account, member } = await mia(h, operator ? [robin, alex] : [alex]);
      const context = operator
        ? { ...contextOf(account), byOperator: true }
        : byGuardian(alex, account);
      await h.inIt((tx) =>
        tx.delete(profileGuardians).where(eq(profileGuardians.accountId, robin)),
      );
      const shown = await page(context);
      expect(shown.profiles).toEqual([{ household: 'Ash Lane', unguarded: false }]);
      const input = { shownAs: 'former member', expected: shown.expected };
      expect(await deleteAccount(context, input)).toEqual({ ok: true });
      const kept = await h.inIt((tx) => tx.select().from(profileGuardians));
      expect(kept.every(({ memberId }) => memberId === member)).toBe(true);
      expect(kept.map(({ accountId }) => accountId).sort()).toEqual(
        (operator ? [robin, alex] : [alex]).sort(),
      );
    },
  );

  it('is the child’s own to do once the account is, without asking a guardian', async () => {
    const h = await published();
    const { account, member } = await mia(h, []);
    const own = { managed: false, email: `mia-${account}@example.org` };
    await db.update(accounts).set(own).where(eq(accounts.id, account));
    expect(await accountDeletionOf(byGuardian(await accountOf(h, h.robin), account))).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    expect(await pageOf(account)).toMatchObject({
      households: [],
      profiles: [{ household: 'Ash Lane', unguarded: false }],
    });
    expect(await erase(account)).toEqual({ ok: true });
    expect(await memberOf(h, member)).toMatchObject({ name: 'Mia', leftAt: null, accountId: null });
  });

  it('starts the year of the consent of a profile that is gone (ADR-0012 §5)', async () => {
    const h = await published();
    const robin = await accountOf(h, h.robin);
    const { account, member } = await mia(h, [robin]);
    const deletedAt = new Date('2026-10-01T08:00:00Z');
    await h.inIt(async (tx) => {
      const gone = { memberId: null, childName: 'Mia', profileDeletedAt: deletedAt };
      await tx.update(parentalConsents).set(gone);
      await tx.delete(profileGuardians);
      await tx.delete(members).where(eq(members.id, member));
    });
    expect(await eraseFor(robin, account)).toEqual({ ok: true });
    expect(await h.inIt((tx) => tx.select().from(parentalConsents))).toMatchObject([
      { childName: 'Mia', profileDeletedAt: new Date('2026-10-09T08:00:00Z') },
    ]);
  });
});
