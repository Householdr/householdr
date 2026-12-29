import {
  absences,
  accountDataHouseholds,
  accounts,
  activityLog,
  assignments,
  inHousehold,
  invitations,
  ledgerEntries,
  households,
  members,
  notifications,
  parentalConsents,
  profileGuardians,
  shareChanges,
  taskConstraints,
  type Database,
} from '@householdr/db';
import { idleQueue, startTestQueue, testDatabase } from '@householdr/db/testing';
import { desc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { householdBalances } from '../ledger/balances';
import { settlePlanWeek } from '../ledger/settle-plan-week';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { proposeSwap } from '../plans/swaps';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { viewPlan } from '../plans/view-plan';
import { onlyGuardian } from '../testing';
import { householdActivity } from './activity';
import { correctProfile, profileToCorrect } from './correct-profile';
import { deleteProfile, deleteProfileByOperator, profileToDelete } from './delete-profile';
import { acceptInvitation, invite, openInvitation } from './invitations';
import { leaveHousehold } from './leave';
import { viewHousehold, type HouseholdContext } from './membership';
import { removeMember } from './remove-member';
import { unlinkAccount } from './unlink-account';

// Heads deleting a profile without an account (ADR-0012 §2, §5, §6, with their clarifications), on
// a real database (TEST-11) with a clock the tests set (TEST-2).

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

// The household's clock reads Thursday 8 October 2026, 10:00 in Brussels; weeks start on Mondays.
const thisWeek = '2026-10-05';

const recently = (context: HouseholdContext, recentSignIn = true) => ({
  ...context,
  queue: idleQueue,
  recentSignIn,
});

const row = async (h: PlannedHousehold, id: string) => {
  const [found] = await h.inIt((tx) => tx.select().from(members).where(eq(members.id, id)));
  return found;
};

/** Adds Kim, a child of ten without an account, with Robin as guardian and Robin's consent. */
const addKim = async (h: PlannedHousehold) => {
  const accountId = (await row(h, h.robin))?.accountId;
  if (!accountId) throw new Error('No account');
  return h.inIt(async (tx) => {
    const { householdId } = h;
    const [kim] = await tx
      .insert(members)
      .values({
        householdId,
        name: 'Kim',
        role: 'child',
        birthDate: '2016-03-01',
        joinedAt: new Date('2026-09-01T00:00:00Z'),
      })
      .returning({ id: members.id });
    if (!kim) throw new Error('No Kim');
    await tx.insert(profileGuardians).values({ householdId, memberId: kim.id, accountId });
    await tx.insert(parentalConsents).values({
      householdId,
      memberId: kim.id,
      givenBy: accountId,
      givenAt: new Date('2026-09-01T10:00:00Z'),
      text: 'I consent.',
      language: 'en',
    });
    return kim.id;
  });
};

/** Adds Sam, an adult without an account, who joined before this week's plan. */
const addSam = async (h: PlannedHousehold) => {
  const [sam] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values({
        householdId: h.householdId,
        name: 'Sam',
        role: 'adult',
        joinedAt: new Date('2026-09-01T00:00:00Z'),
      })
      .returning({ id: members.id }),
  );
  if (!sam) throw new Error('No Sam');
  return sam.id;
};

/** The invitation link of profile `member`. */
const linkFor = async (h: PlannedHousehold, member: string) => {
  const link = await invite(h.head, { member });
  if (!link.ok) throw new Error(`No link: ${link.error}`);
  return link;
};

/** Robin, Alex and Kim, with this week's plan published, dishes every day from Monday. */
const started = async ({ share }: { share?: number } = {}) => {
  const h = await plannedHousehold(db, { started: thisWeek, startedNow: true });
  const kim = await addKim(h);
  // As set during setup: on the member alone, without a change to a share kept.
  if (share !== undefined) await h.share(kim, share);
  h.clock.advance({ hours: -3 * 24 });
  await h.task('Dishes', 100, 'daily', thisWeek);
  await draftPlan(h.head, { week: thisWeek });
  const plan = await h.plan(thisWeek);
  await publishPlan(h.head, { week: thisWeek, version: plan?.version });
  h.clock.advance({ hours: 3 * 24 });
  return { ...h, kim };
};

/** Every value stored in the household that has `text` in it, by table and column. */
const storedWith = (h: PlannedHousehold, text: string) =>
  h.inIt(async (tx) => {
    const found: string[] = [];
    for (const [name, table] of Object.entries({
      members,
      activityLog,
      parentalConsents,
      shareChanges,
      notifications,
      profileGuardians,
    })) {
      for (const stored of await tx.select().from(table)) {
        for (const [column, value] of Object.entries(stored)) {
          if (JSON.stringify(value).includes(text)) found.push(`${name}.${column}`);
        }
      }
    }
    return found;
  });

describe('deleteProfile (ADR-0012 §6)', () => {
  it('deletes all of a profile with no history, and detaches its consent for its year', async () => {
    const h = await plannedHousehold(db, { started: null });
    const kim = await addKim(h);
    expect(await deleteProfile(recently(h.head), { member: kim })).toEqual({ ok: true });
    expect(await row(h, kim)).toBeUndefined();
    expect(await h.inIt((tx) => tx.select().from(profileGuardians))).toEqual([]);
    expect(await h.inIt((tx) => tx.select().from(parentalConsents))).toMatchObject([
      {
        householdId: h.householdId,
        memberId: null,
        childName: 'Kim',
        childBirthDate: '2016-03-01',
        profileDeletedAt: new Date('2026-10-08T08:00:00Z'),
        givenAt: new Date('2026-09-01T10:00:00Z'),
        text: 'I consent.',
        language: 'en',
      },
    ]);
    // Not logged before the start (ADR-0018 §5).
    expect(await h.inIt((tx) => tx.select().from(activityLog))).toEqual([]);
  });

  it('deletes the reminders of their tasks, which would read as the reader’s own (ADR-0014 §2)', async () => {
    const h = await plannedHousehold(db, { started: null });
    const kim = await addKim(h);
    const own = { householdId: h.householdId, memberId: h.robin, at: new Date() };
    await h.inIt((tx) =>
      tx.insert(notifications).values([
        { ...own, kind: 'reminder.due', subjectId: kim, reminded: [] },
        { ...own, kind: 'reminder.due', reminded: [] },
      ]),
    );
    expect(await deleteProfile(recently(h.head), { member: kim })).toEqual({ ok: true });
    const left = await h.inIt((tx) =>
      tx.select({ to: notifications.memberId, of: notifications.subjectId }).from(notifications),
    );
    expect(left).toEqual([{ to: h.robin, of: null }]);
  });

  it('keeps only a nameless record of one the others’ balances depend on (ADR-0002 §7)', async () => {
    const h = await started();
    const task = await h.task('Bins', 10, 'weekly', '2026-10-12');
    await h.inIt((tx) =>
      tx.insert(taskConstraints).values({
        householdId: h.householdId,
        taskId: task,
        memberId: h.kim,
        constraint: 'excluded',
      }),
    );
    expect(await deleteProfile(recently(h.head), { member: h.kim })).toEqual({ ok: true });
    expect(await row(h, h.kim)).toMatchObject({
      name: '',
      role: 'adult',
      birthDate: null,
      accountId: null,
      sharePercent: null,
      showsName: false,
      leftAt: new Date('2026-10-08T08:00:00Z'),
    });
    expect(await h.inIt((tx) => tx.select().from(profileGuardians))).toEqual([]);
    expect(await h.inIt((tx) => tx.select().from(taskConstraints))).toEqual([]);
    // The name and birth date are left in the detached consent record alone.
    expect(await storedWith(h, 'Kim')).toEqual(['parentalConsents.childName']);
    expect(await storedWith(h, '2016-03-01')).toEqual(['parentalConsents.childBirthDate']);
  });

  it('shows them as a former member, whose open work goes to the others, and logs it', async () => {
    const h = await started();
    expect(await deleteProfile(recently(h.head), { member: h.kim })).toEqual({ ok: true });
    const plan = await viewPlan(h.head);
    expect(JSON.stringify(plan)).not.toContain('Kim');
    const household = await viewHousehold(h.head);
    expect(JSON.stringify(household)).not.toContain('Kim');
    const log = await householdActivity(h.adult);
    expect(log.ok && log.entries.map((e) => [e.action, e.actor, e.subject])).toEqual([
      ['member.removed', 'Robin', null],
    ]);
  });

  it('links no account to the household through the profile any more (ADR-0018 §2, clarification)', async () => {
    const h = await started();
    const [account] = await db
      .insert(accounts)
      .values({ name: 'Pat', email: 'pat@example.org', culture: 'en-BE' })
      .returning({ id: accounts.id });
    if (!account) throw new Error('No account');
    // A guardian who was a member and left, so has no say (ADR-0029).
    const { householdId } = h;
    const left = { householdId, name: 'Pat', role: 'adult' as const, formerAccountId: account.id };
    await h.inIt(async (tx) => {
      await tx.insert(members).values({ ...left, leftAt: new Date('2026-10-07T10:00:00Z') });
      await tx
        .insert(profileGuardians)
        .values({ householdId, memberId: h.kim, accountId: account.id });
    });
    expect(await accountDataHouseholds(db, account.id)).toEqual([h.householdId]);
    expect(await deleteProfile(recently(h.head), { member: h.kim })).toEqual({ ok: true });
    // Without their own former membership, nothing ties them to it.
    await h.inIt((tx) => tx.delete(members).where(eq(members.formerAccountId, account.id)));
    expect(await accountDataHouseholds(db, account.id)).toEqual([]);
    expect(await row(h, h.kim)).toMatchObject({ accountId: null, formerAccountId: null });
  });

  it('is not for someone who left, whose record stays their account’s (ADR-0018 §2)', async () => {
    const h = await started();
    const alex = (await row(h, h.alex))?.accountId ?? '';
    expect(await removeMember(recently(h.head), { member: h.alex })).toEqual({ ok: true });
    expect(await deleteProfile(recently(h.head), { member: h.alex })).toEqual({
      ok: false,
      error: 'not-found',
    });
    expect(await row(h, h.alex)).toMatchObject({ name: 'Alex', formerAccountId: alex });
    expect(await accountDataHouseholds(db, alex)).toEqual([h.householdId]);
  });

  it('deletes the profile of a former member who never had an account, without a name (§6, clarification)', async () => {
    const h = await started();
    expect(await removeMember(recently(h.head), { member: h.kim })).toEqual({ ok: true });
    expect(await profileToDelete(recently(h.head), { member: h.kim })).toEqual({
      ok: true,
      household: 'Ash Lane',
      name: null,
      consent: true,
      birthDate: true,
      ...{ guarded: false, asked: false },
      confirm: false,
      logged: true,
    });
    const left = (await row(h, h.kim))?.leftAt;
    // Anyone who isn't a head gets the same for every former member, as for one who isn't there.
    const [sam] = await h.inIt((tx) =>
      tx
        .insert(members)
        .values({
          householdId: h.householdId,
          name: 'Sam',
          role: 'adult',
          hadAccount: true,
          leftAt: new Date(h.clock.now().epochMilliseconds),
        })
        .returning({ id: members.id }),
    );
    for (const ask of [profileToDelete, deleteProfile]) {
      for (const member of [h.kim, sam?.id, crypto.randomUUID()]) {
        expect(await ask(recently(h.adult), { member })).toEqual({ ok: false, error: 'not-found' });
      }
    }
    expect(await deleteProfile(recently(h.head, false), { member: h.kim })).toEqual({
      ok: false,
      error: 'not-recent',
    });
    h.clock.advance({ hours: 24 });
    const deleted = { ok: true, former: true };
    expect(await deleteProfile(recently(h.head), { member: h.kim })).toEqual(deleted);
    // Only the record the others' balances depend on stays, from when they left.
    expect(await row(h, h.kim)).toMatchObject({
      name: '',
      role: 'adult',
      birthDate: null,
      leftAt: left,
    });
    expect(await h.inIt((tx) => tx.select().from(profileGuardians))).toEqual([]);
    expect(await storedWith(h, 'Kim')).toEqual(['parentalConsents.childName']);
    expect(await storedWith(h, '2016-03-01')).toEqual(['parentalConsents.childBirthDate']);
    // That it was deleted, never whose.
    const entries = await h.inIt((tx) =>
      tx
        .select({ action: activityLog.action, subject: activityLog.subjectId })
        .from(activityLog)
        .orderBy(desc(activityLog.at)),
    );
    expect(entries[0]).toEqual({ action: 'profile.deleted', subject: null });
    // Once: nothing is left to delete.
    for (const again of [profileToDelete, deleteProfile]) {
      expect(await again(recently(h.head), { member: h.kim })).toEqual({
        ok: false,
        error: 'not-found',
      });
    }
  });

  it('leaves the profile of a former child while another guardian has a say (ADR-0029)', async () => {
    const h = await started();
    const { householdId } = h;
    const alex = (await row(h, h.alex))?.accountId ?? '';
    await onlyGuardian(db, { householdId, child: h.kim, account: alex });
    await removeMember(recently(h.head), { member: h.kim });
    expect(await profileToDelete(recently(h.head), { member: h.kim })).toMatchObject({
      name: null,
      guarded: true,
    });
    expect(await deleteProfile(recently(h.head), { member: h.kim })).toEqual({
      ok: false,
      error: 'guarded',
    });
    expect(await row(h, h.kim)).toMatchObject({ name: 'Kim' });
    // Not once that guardian left the household themself.
    expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toMatchObject({ ok: true });
    expect(await profileToDelete(recently(h.head), { member: h.kim })).toMatchObject({
      guarded: false,
    });
    expect(await deleteProfile(recently(h.head), { member: h.kim })).toMatchObject({ ok: true });
  });

  it('never deletes that of a former member who had an account, also once it is gone (§2, clarification)', async () => {
    const h = await started();
    const alex = (await row(h, h.alex))?.accountId ?? '';
    expect(await removeMember(recently(h.head), { member: h.alex })).toEqual({ ok: true });
    await db.delete(accounts).where(eq(accounts.id, alex));
    expect(await row(h, h.alex)).toMatchObject({ formerAccountId: null, hadAccount: true });
    expect(await deleteProfile(recently(h.head), { member: h.alex })).toEqual({
      ok: false,
      error: 'not-found',
    });
    expect(await row(h, h.alex)).toMatchObject({ name: 'Alex' });
  });

  it('never deletes that of a current member who had an account, a child’s included (§6, clarification)', async () => {
    const h = await started();
    const sam = await addSam(h);
    expect(await unlinkAccount({ ...recently(h.head), queue }, { member: h.alex })).toEqual({
      ok: true,
    });
    await h.inIt((tx) => tx.update(members).set({ hadAccount: true }).where(eq(members.id, h.kim)));
    for (const member of [h.alex, h.kim]) {
      expect(await profileToCorrect(h.head, { member })).toMatchObject({ deletable: false });
      for (const use of [profileToDelete, deleteProfile]) {
        expect(await use(recently(h.head), { member })).toEqual({
          ok: false,
          error: 'not-allowed',
        });
      }
    }
    expect(await row(h, h.alex)).toMatchObject({ name: 'Alex', leftAt: null });
    expect(await row(h, h.kim)).toMatchObject({ name: 'Kim', leftAt: null });
    // They can be removed, and one who never had an account can still be deleted.
    expect(await removeMember(recently(h.head), { member: h.alex })).toEqual({ ok: true });
    expect(await profileToCorrect(h.head, { member: sam })).toMatchObject({ deletable: true });
    expect(await deleteProfile(recently(h.head), { member: sam })).toEqual({ ok: true });
  });

  it('is offered with a former member’s balance, to heads only', async () => {
    const h = await started();
    await removeMember(recently(h.head), { member: h.alex });
    await removeMember(recently(h.head), { member: h.kim });
    const offered = async (context: HouseholdContext) => {
      const result = await householdBalances(context);
      return result.ok && result.former.flatMap(({ deletes }) => deletes ?? []);
    };
    expect(await offered(h.head)).toEqual([h.kim]);
    expect(await offered(h.adult)).toEqual([]);
    await deleteProfile(recently(h.head), { member: h.kim });
    expect(await offered(h.head)).toEqual([]);
  });

  it('settles the week with the share they had, one set before the start too (ADR-0002 §1)', async () => {
    // A child of ten has 49% by default, kept in whole percent.
    for (const [share, percent] of [
      [undefined, 49],
      [25, 25],
    ] as const) {
      const h = await started(share === undefined ? {} : { share });
      expect(await deleteProfile(recently(h.head), { member: h.kim })).toEqual({ ok: true });
      await h.doEverything(thisWeek);
      h.clock.advance({ hours: 5 * 24 });
      await settlePlanWeek(h.scheduler, { week: thisWeek });
      const entries = await h.inIt((tx) => tx.select().from(ledgerEntries));
      const change = new Map(entries.map((e) => [e.memberId, e.change]));
      // Kim was there from Monday to Thursday 10:00, 82 of the week's 168 hours.
      const hours = (82 * percent) / 100;
      expect(change.get(h.kim)).toBeCloseTo((-700 * hours) / (168 + 168 + hours), 6);
      expect(change.get(h.robin)).toBeCloseTo((700 * (168 + hours)) / (168 + 168 + hours), 6);
    }
  });

  it('keeps their shares until the last week they were in is settled, never longer (ADR-0012 §1)', async () => {
    const h = await started();
    const shares = () => h.inIt((tx) => tx.select().from(shareChanges));
    await draftPlan(h.scheduler, { week: '2026-10-12' });
    await publishPlan(h.scheduler, { week: '2026-10-12' });
    expect(await deleteProfile(recently(h.head), { member: h.kim })).toEqual({ ok: true });
    expect(await shares()).not.toEqual([]);
    h.clock.advance({ hours: 5 * 24 });
    // Next week's plan is still open, but they were never in that week.
    await settlePlanWeek(h.scheduler, { week: thisWeek });
    expect(await shares()).toEqual([]);

    // Nothing left to settle: they go at once.
    const settled = await started();
    settled.clock.advance({ hours: 5 * 24 });
    await settlePlanWeek(settled.scheduler, { week: thisWeek });
    const ledger = () =>
      settled.inIt((tx) => tx.select().from(ledgerEntries).orderBy(ledgerEntries.id));
    const before = await ledger();
    expect(before.map((e) => e.memberId)).toContain(settled.kim);
    expect(await deleteProfile(recently(settled.head), { member: settled.kim })).toEqual({
      ok: true,
    });
    // The entries, theirs too, stay as they are (ADR-0002 §7).
    expect(await ledger()).toEqual(before);
    expect(await row(settled, settled.kim)).toMatchObject({ name: '' });
    expect(await settled.inIt((tx) => tx.select().from(shareChanges))).toEqual([]);
  });

  it('leaves the shares of members and of those who only left', async () => {
    const h = await started({ share: 25 });
    expect(await removeMember(recently(h.head), { member: h.kim })).toEqual({ ok: true });
    h.clock.advance({ hours: 5 * 24 });
    await settlePlanWeek(h.scheduler, { week: thisWeek });
    expect(await h.inIt((tx) => tx.select().from(shareChanges))).not.toEqual([]);
  });

  it('settles the week as if they had only been removed (ADR-0005 §4)', async () => {
    const settledAfter = async (
      end: (
        context: Parameters<typeof removeMember>[0],
        input: unknown,
      ) => Promise<{ ok: boolean }>,
    ) => {
      const h = await started();
      expect(await end(recently(h.head), { member: h.kim })).toEqual({ ok: true });
      await h.doEverything(thisWeek);
      h.clock.advance({ hours: 5 * 24 });
      expect(await settlePlanWeek(h.scheduler, { week: thisWeek })).toMatchObject({
        settled: true,
      });
      const entries = await h.inIt((tx) =>
        tx
          .select({ member: ledgerEntries.memberId, change: ledgerEntries.change })
          .from(ledgerEntries)
          .where(eq(ledgerEntries.kind, 'settlement')),
      );
      const change = (id: string) => entries.find(({ member }) => member === id)?.change ?? NaN;
      return [change(h.robin), change(h.alex), change(h.kim)];
    };
    const removed = await settledAfter(removeMember);
    const deleted = await settledAfter(deleteProfile);
    const later = await settledAfter(async (context, input) => {
      await removeMember(context, input);
      const { ok } = await deleteProfile(context, input);
      return ok ? { ok } : { ok, error: 'not-found' };
    });
    expect(Math.abs(removed[2] ?? 0)).toBeGreaterThan(10);
    // The share is kept in whole percent, so to a minute or two.
    for (const [i, change] of removed.entries()) {
      expect(Math.abs((deleted[i] ?? NaN) - change)).toBeLessThan(2);
      expect(Math.abs((later[i] ?? NaN) - change)).toBeLessThan(2);
    }
  });

  it('takes the absences of the days to come along', async () => {
    const h = await started();
    await h.inIt((tx) =>
      tx.insert(absences).values({
        householdId: h.householdId,
        memberId: h.kim,
        firstDay: '2026-10-20',
        lastDay: '2026-10-22',
      }),
    );
    expect(await deleteProfile(recently(h.head), { member: h.kim })).toEqual({ ok: true });
    expect(await h.inIt((tx) => tx.select().from(absences))).toEqual([]);
  });

  it('takes their invitation link and notifications along', async () => {
    const h = await started();
    const sam = await addSam(h);
    const { token } = await linkFor(h, sam);
    await h.inIt((tx) =>
      tx.insert(notifications).values({
        householdId: h.householdId,
        memberId: h.kim,
        kind: 'plan.published',
        at: new Date('2026-10-05T08:00:00Z'),
        week: thisWeek,
      }),
    );
    for (const member of [sam, h.kim]) {
      expect(await deleteProfile(recently(h.head), { member })).toEqual({ ok: true });
    }
    expect(await openInvitation({ db, clock: h.clock }, token)).toBeNull();
    expect(await h.inIt((tx) => tx.select().from(invitations))).toEqual([]);
    const left = await h.inIt((tx) => tx.select().from(notifications));
    expect(left.filter(({ memberId }) => memberId === h.kim)).toEqual([]);
  });

  it('tells whoever gets their work, whoever offered them a swap and the other heads, as removing them does (ADR-0014 §2)', async () => {
    const h = await started();
    await h.inIt((tx) => tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex)));
    // All of what is left to do is Kim's, so that Alex gets some of it, but for two days' dishes:
    // Alex and Robin each offer Kim theirs.
    await h.inIt((tx) => tx.update(assignments).set({ memberId: h.kim }));
    const last = await h.inIt((tx) =>
      tx.select().from(assignments).orderBy(desc(assignments.windowStart)).limit(2),
    );
    for (const [i, context] of [h.adult, h.head].entries()) {
      const give = last[i]?.id;
      if (!give) throw new Error('No dishes');
      const from = context.member.id;
      await h.inIt((tx) =>
        tx.update(assignments).set({ memberId: from }).where(eq(assignments.id, give)),
      );
      expect(await proposeSwap(context, { from, give, to: h.kim })).toMatchObject({ ok: true });
    }
    await h.inIt((tx) => tx.delete(notifications));
    expect(await deleteProfile(recently(h.head), { member: h.kim })).toEqual({ ok: true });
    const told = await h.inIt((tx) => tx.select().from(notifications).orderBy(notifications.kind));
    expect(told).toMatchObject([
      // Named by the record that is left, which has no name: "A former member" (ADR-0012 §6).
      { memberId: h.alex, kind: 'membership.ended', subjectId: h.kim },
      { memberId: h.alex, kind: 'plan.changed' },
      // Alex's offer no longer applies; Robin, who deletes the profile, isn't told of theirs.
      { memberId: h.alex, kind: 'swap.closed' },
    ]);
  });

  it('needs a recent sign-in, and changes nothing without one (ADR-0010 §6)', async () => {
    const h = await started();
    expect(await deleteProfile(recently(h.head, false), { member: h.kim })).toEqual({
      ok: false,
      error: 'not-recent',
    });
    expect(await row(h, h.kim)).toMatchObject({ name: 'Kim', leftAt: null });
    expect(await h.inIt((tx) => tx.select().from(parentalConsents))).toMatchObject([
      { memberId: h.kim, childName: null },
    ]);
  });

  it('is for heads with two factors, on a profile without an account (TEST-4)', async () => {
    const h = await started();
    const single = { ...h.head, member: { ...h.head.member, twoFactor: false } };
    for (const [context, member] of [
      [h.adult, h.kim],
      [single, h.kim],
      [h.head, h.alex],
      [h.head, h.robin],
    ] as const) {
      expect(await deleteProfile(recently(context), { member })).toEqual({
        ok: false,
        error: 'not-allowed',
      });
      expect(await profileToDelete(recently(context), { member })).toEqual({
        ok: false,
        error: 'not-allowed',
      });
    }
  });

  it('finds no profile of another household, nor one deleted already (ADR-0017 §2, TEST-4)', async () => {
    const h = await started();
    const other = await started();
    for (const member of [other.kim, 'Kim']) {
      for (const use of [deleteProfile, profileToDelete]) {
        expect(await use(recently(h.head), { member })).toEqual({ ok: false, error: 'not-found' });
      }
    }
    expect(await row(other, other.kim)).toMatchObject({ name: 'Kim', leftAt: null });
    expect(await deleteProfile(recently(h.head), { member: h.kim })).toEqual({ ok: true });
    expect(await deleteProfile(recently(h.head), { member: h.kim })).toEqual({
      ok: false,
      error: 'not-found',
    });
    // The detached consent stays inside its household (SEC-14).
    expect(
      await inHousehold(db, other.householdId, (tx) =>
        tx.select({ child: parentalConsents.childName }).from(parentalConsents),
      ),
    ).toEqual([{ child: null }]);
  });
});

describe('deleteProfileByOperator, for whoever objects (ADR-0012 §6, clarification)', () => {
  const byOperator = (h: PlannedHousehold, member: unknown, { preview = false } = {}) =>
    deleteProfileByOperator(
      { db, clock: h.clock },
      { household: h.householdId, member },
      { preview },
    );
  /** What is stored of the household that deleting a profile may change. */
  const everything = (h: PlannedHousehold) =>
    h.inIt(async (tx) => [
      await tx.select().from(members).orderBy(members.id),
      await tx.select().from(assignments).orderBy(assignments.id),
      await tx.select().from(profileGuardians).orderBy(profileGuardians.id),
      await tx.select().from(parentalConsents).orderBy(parentalConsents.id),
      await tx.select().from(shareChanges).orderBy(shareChanges.id),
      await tx.select().from(notifications).orderBy(notifications.id),
      await tx.select().from(activityLog).orderBy(activityLog.id),
    ]);

  it('leaves of a member the same record as when a head deletes them, and settles the same', async () => {
    const leaves = async (end: (h: Awaited<ReturnType<typeof started>>) => Promise<unknown>) => {
      const h = await started();
      expect(await end(h)).toMatchObject({ ok: true });
      const { name, role, birthDate, accountId, showsName, leftAt } = (await row(h, h.kim)) ?? {};
      const consents = await h.inIt((tx) => tx.select().from(parentalConsents));
      const stored = [await storedWith(h, 'Kim'), await storedWith(h, '2016-03-01')];
      const open = await h.inIt((tx) =>
        tx.select().from(assignments).where(eq(assignments.memberId, h.kim)),
      );
      await h.doEverything(thisWeek);
      h.clock.advance({ hours: 5 * 24 });
      await settlePlanWeek(h.scheduler, { week: thisWeek });
      const entries = await h.inIt((tx) => tx.select().from(ledgerEntries));
      const change = (id: string) => entries.find(({ memberId }) => memberId === id)?.change;
      return {
        record: { name, role, birthDate, accountId, showsName, leftAt },
        consents: consents.map(({ memberId, childName, childBirthDate, profileDeletedAt }) => ({
          memberId,
          childName,
          childBirthDate,
          profileDeletedAt,
        })),
        stored,
        open: open.length,
        balances: [change(h.robin), change(h.alex), change(h.kim)],
      };
    };
    const byHead = await leaves((h) => deleteProfile(recently(h.head), { member: h.kim }));
    expect(byHead.record.name).toBe('');
    expect(byHead.consents).toHaveLength(1);
    expect(byHead.balances[2]).toBeLessThan(-10);
    expect(await leaves((h) => byOperator(h, h.kim))).toEqual(byHead);
  });

  it('deletes all of one with no history, of an adult and before the start too', async () => {
    const h = await plannedHousehold(db, { started: null });
    const sam = await addSam(h);
    const { token } = await linkFor(h, sam);
    expect(await byOperator(h, sam)).toEqual({
      ok: true,
      former: false,
      hadAccount: false,
      consents: 0,
      guardians: [],
    });
    expect(await row(h, sam)).toBeUndefined();
    expect(await openInvitation({ db, clock: h.clock }, token)).toBeNull();
  });

  it('deletes that of a former member, and tells nobody', async () => {
    const h = await started();
    expect(await removeMember(recently(h.head), { member: h.kim })).toEqual({ ok: true });
    const left = (await row(h, h.kim))?.leftAt;
    const before = (await everything(h)).slice(-2);
    h.clock.advance({ hours: 24 });
    expect(await byOperator(h, h.kim)).toMatchObject({ ok: true, former: true, consents: 1 });
    expect(await row(h, h.kim)).toMatchObject({ name: '', birthDate: null, leftAt: left });
    expect(await storedWith(h, 'Kim')).toEqual(['parentalConsents.childName']);
    expect((await everything(h)).slice(-2)).toEqual(before);
    // Once: nothing is left to delete.
    expect(await byOperator(h, h.kim)).toEqual({ ok: false, error: 'not-found' });
  });

  it('tells only the heads that a membership ended, as leaving does, and logs nothing (ADR-0018 §2, §8)', async () => {
    const h = await started();
    await h.inIt((tx) => tx.update(assignments).set({ memberId: h.kim }));
    await h.inIt((tx) => tx.delete(notifications));
    expect(await byOperator(h, h.kim)).toMatchObject({ ok: true });
    // Alex got work of Kim's, which leaving doesn't tell.
    const alexs = await h.inIt((tx) =>
      tx.select().from(assignments).where(eq(assignments.memberId, h.alex)),
    );
    expect(alexs).not.toEqual([]);
    const told = await h.inIt((tx) => tx.select().from(notifications));
    expect(told).toMatchObject([{ memberId: h.robin, kind: 'membership.ended', subjectId: h.kim }]);
    expect(told).toHaveLength(1);
    expect(await h.inIt((tx) => tx.select().from(activityLog))).toEqual([]);
  });

  it('says what it would do first, and changes nothing', async () => {
    const h = await started();
    const robin = (await row(h, h.robin))?.accountId;
    const before = await everything(h);
    const says = { ok: true, former: false, hadAccount: false, consents: 1, guardians: [robin] };
    expect(await byOperator(h, h.kim, { preview: true })).toEqual(says);
    expect(await everything(h)).toEqual(before);
    expect(await byOperator(h, h.kim)).toEqual(says);
  });

  it('names every guardian with a say, for the operator to decide, and not one who left themself (ADR-0029)', async () => {
    const h = await started();
    const alex = (await row(h, h.alex))?.accountId ?? '';
    await onlyGuardian(db, { householdId: h.householdId, child: h.kim, account: alex });
    expect(await byOperator(h, h.kim, { preview: true })).toMatchObject({ guardians: [alex] });
    expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toMatchObject({ ok: true });
    expect(await byOperator(h, h.kim, { preview: true })).toMatchObject({ guardians: [] });
  });

  it('refuses a profile an account is linked to, also of a former member whose account is still there (ADR-0018 §2)', async () => {
    const h = await started();
    const refusal = { ok: false, error: 'has-account' };
    const refuses = async (member: string) => {
      const before = await everything(h);
      for (const preview of [true, false]) {
        expect(await byOperator(h, member, { preview })).toEqual(refusal);
      }
      expect(await everything(h)).toEqual(before);
    };
    await refuses(h.robin);
    await refuses(h.alex);
    // Their account's own pages still list the household, and change how it shows them.
    expect(await removeMember(recently(h.head), { member: h.alex })).toEqual({ ok: true });
    await refuses(h.alex);
  });

  it('deletes that of a current member whose account was unlinked, and leaves the account its own', async () => {
    const h = await started();
    const { householdId } = h;
    const alex = (await row(h, h.alex))?.accountId ?? '';
    // Alex is Kim's guardian, and gave the consent.
    await onlyGuardian(db, { householdId, child: h.kim, account: alex });
    await h.inIt((tx) => tx.update(parentalConsents).set({ givenBy: alex }));
    expect(await unlinkAccount({ ...recently(h.head), queue }, { member: h.alex })).toEqual({
      ok: true,
    });
    const says = { ok: true, former: false, hadAccount: true, consents: 0, guardians: [] };
    expect(await byOperator(h, h.alex, { preview: true })).toEqual(says);
    expect(await byOperator(h, h.alex)).toEqual(says);
    expect(await row(h, h.alex)).toMatchObject({
      name: '',
      showsName: false,
      accountId: null,
      formerAccountId: null,
      leftAt: new Date('2026-10-08T08:00:00Z'),
    });
    expect(await storedWith(h, 'Alex')).toEqual([]);
    // The unlinking stays in the log, of a former member now.
    const log = await householdActivity(h.head);
    expect(log.ok && log.entries.map((e) => [e.action, e.actor, e.subject])).toEqual([
      ['account.unlinked', 'Robin', null],
    ]);
    // What was the account's, not the profile's: Alex still guards Kim, with a say, and gave the
    // consent, for which the account's download has the household.
    expect(await accountDataHouseholds(db, alex)).toEqual([householdId]);
    expect(await h.inIt((tx) => tx.select().from(parentalConsents))).toMatchObject([
      { memberId: h.kim, givenBy: alex, childName: null },
    ]);
    expect(await byOperator(h, h.kim, { preview: true })).toMatchObject({ guardians: [alex] });
  });

  it('deletes that of a former member who shows by name, once their account is gone', async () => {
    const h = await started();
    const alex = (await row(h, h.alex))?.accountId ?? '';
    expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toMatchObject({ ok: true });
    await db.delete(accounts).where(eq(accounts.id, alex));
    expect(JSON.stringify(await householdBalances(h.head))).toContain('Alex');
    const left = (await row(h, h.alex))?.leftAt;
    h.clock.advance({ hours: 24 });
    expect(await byOperator(h, h.alex)).toEqual({
      ok: true,
      former: true,
      hadAccount: true,
      consents: 0,
      guardians: [],
    });
    expect(await row(h, h.alex)).toMatchObject({ name: '', showsName: false, leftAt: left });
    expect(await storedWith(h, 'Alex')).toEqual([]);
    expect(JSON.stringify(await householdBalances(h.head))).not.toContain('Alex');
  });

  it('finds no profile in another household, nor by what isn’t an id (ADR-0017 §2, TEST-4)', async () => {
    const h = await started();
    const other = await started();
    const none = { ok: false, error: 'not-found' };
    for (const member of [other.kim, crypto.randomUUID(), 'Kim', undefined]) {
      expect(await byOperator(h, member)).toEqual(none);
    }
    for (const household of ['Ash Lane', undefined, crypto.randomUUID()]) {
      const input = { household, member: h.kim };
      const operator = { db, clock: h.clock };
      expect(await deleteProfileByOperator(operator, input, { preview: false })).toEqual(none);
    }
    expect(await row(h, h.kim)).toMatchObject({ name: 'Kim', leftAt: null });
    expect(await row(other, other.kim)).toMatchObject({ name: 'Kim', leftAt: null });
  });

  it('works in a household that is closed, which stays closed since the same moment', async () => {
    const h = await started();
    const closedAt = new Date('2026-10-07T10:00:00Z');
    await h.inIt((tx) => tx.update(households).set({ closedAt }));
    expect(await byOperator(h, h.kim)).toMatchObject({ ok: true });
    expect(await row(h, h.kim)).toMatchObject({ name: '' });
    expect(await h.inIt((tx) => tx.select({ at: households.closedAt }).from(households))).toEqual([
      { at: closedAt },
    ]);
    // Nothing of what closing clears came back (ADR-0012 §1).
    const unlisted = await h.inIt((tx) =>
      tx.select({ on: assignments.unlistedOn }).from(assignments),
    );
    expect(unlisted.filter(({ on }) => on !== null)).toEqual([]);
  });
});

describe('deleting a profile at the same moment as (TEST-10)', () => {
  /** Waits until `count` connections to this database wait for another one's lock. */
  const blocked = (count: number) =>
    expect
      .poll(
        async () => {
          const { rows } = await db.execute(
            sql`select pid from pg_stat_activity
            where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`,
          );
          return rows.length;
        },
        { timeout: 4_000 },
      )
      .toBe(count);
  /** What `first` and `second` come to when both wait for profile `member`, in that order. */
  const inTurn = async (
    h: PlannedHousehold,
    member: string,
    first: () => Promise<unknown>,
    second: () => Promise<unknown>,
  ) => {
    let both!: Promise<PromiseSettledResult<unknown>[]>;
    await h.inIt(async (tx) => {
      await tx.select().from(members).where(eq(members.id, member)).for('update');
      const one = first();
      both = Promise.allSettled([one]);
      await blocked(1);
      both = Promise.allSettled([one, second()]);
      await blocked(2);
    });
    return both;
  };
  const fulfilled = (value: object) => ({ status: 'fulfilled', value });

  it('its invitation is accepted: the profile linked first stays', async () => {
    const h = await started();
    const sam = await addSam(h);
    const { token } = await linkFor(h, sam);
    const [account] = await db
      .insert(accounts)
      .values({
        name: 'Sam',
        email: `${sam}@example.org`,
        emailVerified: true,
        culture: 'en-BE',
      })
      .returning({ id: accounts.id });
    if (!account) throw new Error('No account');
    const results = await inTurn(
      h,
      sam,
      () => acceptInvitation({ db, clock: h.clock, queue }, account.id, token),
      () => deleteProfile(recently(h.head), { member: sam }),
    );
    expect(results).toMatchObject([
      fulfilled({ ok: true }),
      fulfilled({ ok: false, error: 'not-allowed' }),
    ]);
    expect(await row(h, sam)).toMatchObject({ name: 'Sam', leftAt: null });
  });

  it('it is corrected: a correction that comes second finds no profile', async () => {
    const h = await started();
    const consentText = { text: 'I consent.', language: 'en' };
    const results = await inTurn(
      h,
      h.kim,
      () => deleteProfile(recently(h.head), { member: h.kim }),
      () =>
        correctProfile(
          { ...h.head, consentText },
          {
            member: h.kim,
            name: 'Kimi',
            role: 'child',
            birthDate: '2015-03-01',
            consent: false,
            version: 1,
          },
        ),
    );
    expect(results).toMatchObject([
      fulfilled({ ok: true }),
      fulfilled({ ok: false, error: 'not-found' }),
    ]);
    expect(await row(h, h.kim)).toMatchObject({ name: '', birthDate: null });
  });
});

describe('profileToDelete (ADR-0012 §6)', () => {
  it('gives whose profile it is, whether a consent is kept, and whether to confirm first', async () => {
    const h = await started();
    expect(await profileToDelete(recently(h.head), { member: h.kim })).toEqual({
      ok: true,
      household: 'Ash Lane',
      name: 'Kim',
      consent: true,
      birthDate: true,
      ...{ guarded: false, asked: false },
      confirm: false,
      logged: true,
    });
    // Corrected to an adult, who has no birth date to keep (ADR-0012 §2, clarification).
    await h.inIt((tx) =>
      tx.update(members).set({ role: 'adult', birthDate: null }).where(eq(members.id, h.kim)),
    );
    expect(await profileToDelete(recently(h.head), { member: h.kim })).toMatchObject({
      consent: true,
      birthDate: false,
    });
    expect(await profileToDelete(recently(h.head, false), { member: h.kim })).toMatchObject({
      confirm: true,
    });
  });
});
