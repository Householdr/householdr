import {
  accountGuardians,
  accounts,
  activityLog,
  assignments,
  households,
  ledgerEntries,
  members,
  notifications,
  parentalConsents,
  profileGuardians,
  sessions,
  suspensions,
  type Database,
  type Transaction,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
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
    const logged = await ash.inIt((tx) => tx.select().from(activityLog));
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
    expect(await ash.inIt((tx) => tx.select().from(activityLog))).toEqual(logged);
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

  it('needs a recent sign-in, a way to be shown, and an account that isn’t a child’s', async () => {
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
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ role: 'child', birthDate: '2012-03-01' })
        .where(eq(members.id, h.alex)),
    );
    expect(await accountDeletionOf(contextOf(alex))).toEqual({ ok: false, error: 'not-allowed' });
    expect(await deleteAccount(contextOf(alex), { shownAs: 'name', expected })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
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
