import {
  accountGuardians,
  accounts,
  members,
  notifications,
  profileGuardians,
  type Database,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { householdNotifications } from '../notifications/household-notifications';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { managedTestAccount } from '../testing';
import { householdActivity } from './activity';
import { correctProfile } from './correct-profile';
import { deleteProfile, profileToDelete } from './delete-profile';
import { leaveHousehold } from './leave';
import { removeMember } from './remove-member';
import { unlinkAccount } from './unlink-account';

// Whether another guardian has a say in a child's profile (ADR-0029), on a real database (TEST-11)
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

// The household's clock reads Thursday 8 October 2026, 10:00 in Brussels; weeks start on Mondays.
const thisWeek = '2026-10-05';
const consentText = { text: 'I agree to them using Householdr.', language: 'en' };

const accountOf = async (h: PlannedHousehold, id: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ accountId: members.accountId }).from(members).where(eq(members.id, id)),
  );
  if (!row?.accountId) throw new Error('No account');
  return row.accountId;
};

const guards = (h: PlannedHousehold, memberId: string, accountId: string) =>
  h.inIt((tx) =>
    tx.insert(profileGuardians).values({ householdId: h.householdId, memberId, accountId }),
  );

/**
 * Robin, the head, and Alex, both guardians of Kim, born `birthDate`, with this week's plan
 * published, so that whoever leaves stays in the history.
 */
const guarded = async (birthDate = '2016-03-01') => {
  const h = await plannedHousehold(db, { started: thisWeek, startedNow: true });
  const [kim] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values({
        householdId: h.householdId,
        name: 'Kim',
        role: 'child',
        birthDate,
        joinedAt: new Date('2026-10-01T00:00:00Z'),
      })
      .returning({ id: members.id }),
  );
  if (!kim) throw new Error('No Kim');
  await guards(h, kim.id, await accountOf(h, h.robin));
  const alexAccount = await accountOf(h, h.alex);
  await guards(h, kim.id, alexAccount);
  h.clock.advance({ hours: -3 * 24 });
  await h.task('Dishes', 100, 'daily', thisWeek);
  await draftPlan(h.head, { week: thisWeek });
  const plan = await h.plan(thisWeek);
  await publishPlan(h.head, { week: thisWeek, version: plan?.version });
  h.clock.advance({ hours: 3 * 24 });
  return { ...h, head: { ...h.head, recentSignIn: true }, kim: kim.id, alexAccount };
};
type Guarded = Awaited<ReturnType<typeof guarded>>;

const correct = (
  h: Guarded,
  sent: { name?: string; role?: string; birthDate?: string; version?: number },
) =>
  correctProfile(
    { ...h.head, consentText },
    {
      member: h.kim,
      name: 'Kim',
      role: 'child',
      birthDate: '2016-03-01',
      consent: undefined,
      version: 1,
      ...sent,
    },
  );

const kimNow = async (h: Guarded) => {
  const [row] = await h.inIt((tx) =>
    tx
      .select({ name: members.name, role: members.role, birthDate: members.birthDate })
      .from(members)
      .where(eq(members.id, h.kim)),
  );
  return row;
};
const guardians = (h: Guarded) => h.inIt((tx) => tx.select().from(profileGuardians));

const refused = { ok: false, error: 'guarded' };

/** That neither correcting nor deleting Kim's profile goes through, and nothing changes. */
const expectASay = async (h: Guarded) => {
  const before = await kimNow(h);
  expect(await correct(h, { name: 'Kimi' })).toEqual(refused);
  expect(await correct(h, { birthDate: '2015-03-01' })).toEqual(refused);
  // Nor by a birth date that makes them an adult, which would end the other's guardianship.
  expect(await correct(h, { birthDate: '1990-03-01' })).toEqual(refused);
  expect(await correct(h, { role: 'adult', birthDate: '1990-03-01' })).toEqual(refused);
  expect(await profileToDelete(h.head, { member: h.kim })).toMatchObject({ guarded: true });
  expect(await deleteProfile(h.head, { member: h.kim })).toEqual(refused);
  expect(await kimNow(h)).toEqual(before);
  expect(await guardians(h)).toHaveLength(2);
};

/** That a head can correct Kim's profile, then delete it. */
const expectNoSay = async (h: Guarded) => {
  expect(await correct(h, { name: 'Kimi' })).toEqual({ ok: true });
  expect(await profileToDelete(h.head, { member: h.kim })).toMatchObject({ guarded: false });
  expect(await deleteProfile(h.head, { member: h.kim })).toEqual({ ok: true });
};

/** Alex joins again, with a new profile: at `joinedAt`, before this week's plan was drafted. */
const back = async (h: Guarded, joinedAt = new Date('2026-10-01T00:00:00Z')) => {
  const [alex] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values({
        householdId: h.householdId,
        name: 'Alex',
        role: 'adult',
        accountId: h.alexAccount,
        joinedAt,
      })
      .returning({ id: members.id }),
  );
  if (!alex) throw new Error('No Alex');
  return { ...h.adult, member: { ...h.adult.member, id: alex.id } };
};

describe('another guardian’s say in a child’s profile (ADR-0029)', () => {
  it('is that of a guardian in the household', async () => {
    await expectASay(await guarded());
  });

  it('is that of a guardian who was never in the household', async () => {
    const h = await guarded();
    const [pat] = await db
      .insert(accounts)
      .values({ name: 'Pat', email: `pat-${h.householdId}@example.org`, culture: 'en-BE' })
      .returning({ id: accounts.id });
    if (!pat) throw new Error('No account');
    await h.inIt((tx) =>
      tx
        .update(profileGuardians)
        .set({ accountId: pat.id })
        .where(eq(profileGuardians.accountId, h.alexAccount)),
    );
    await expectASay(h);
  });

  it('ends when they leave the household themself', async () => {
    const h = await guarded();
    expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toEqual({ ok: true });
    await expectNoSay(h);
  });

  it('stays when a head removed them', async () => {
    const h = await guarded();
    expect(await removeMember(h.head, { member: h.alex })).toEqual({ ok: true });
    await expectASay(h);
  });

  it('goes by their last membership, if they came back', async () => {
    const left = await guarded();
    await leaveHousehold(left.adult, { shownAs: 'name' });
    await back(left);
    await expectASay(left);

    const removed = await guarded();
    await removeMember(removed.head, { member: removed.alex });
    removed.clock.advance({ hours: 1 });
    expect(await leaveHousehold(await back(removed), { shownAs: 'name' })).toEqual({ ok: true });
    await expectNoSay(removed);
  });

  it('stays when they came back and a head removed them before a plan counted them', async () => {
    const h = await guarded();
    await leaveHousehold(h.adult, { shownAs: 'name' });
    h.clock.advance({ hours: 1 });
    const { member } = await back(h, new Date(h.clock.now().epochMilliseconds));
    h.clock.advance({ hours: 1 });
    expect(await removeMember(h.head, { member: member.id })).toEqual({ ok: true });
    // Their record stays, so the log still shows that a head removed them.
    const activity = await householdActivity(h.head);
    expect(activity.ok && activity.entries[0]).toMatchObject({
      action: 'member.removed',
      subject: null,
    });
    const records = await h.inIt((tx) =>
      tx.select({ id: members.id }).from(members).where(eq(members.id, member.id)),
    );
    expect(records).toHaveLength(1);
    await expectASay(h);
  });

  it('stays when a head unlinked their account, also if they left before and came back', async () => {
    const h = await guarded();
    expect(await unlinkAccount({ ...h.head, queue }, { member: h.alex })).toEqual({ ok: true });
    await expectASay(h);

    const returned = await guarded();
    await leaveHousehold(returned.adult, { shownAs: 'name' });
    const { member } = await back(returned);
    returned.clock.advance({ hours: 1 });
    const unlinked = await unlinkAccount({ ...returned.head, queue }, { member: member.id });
    expect(unlinked).toEqual({ ok: true });
    await expectASay(returned);
  });

  it('ends when they leave themself after an account was unlinked', async () => {
    const h = await guarded();
    await unlinkAccount({ ...h.head, queue }, { member: h.alex });
    h.clock.advance({ hours: 1 });
    expect(await leaveHousehold(await back(h), { shownAs: 'name' })).toEqual({ ok: true });
    await expectNoSay(h);
  });

  it('isn’t the acting head’s own', async () => {
    const h = await guarded();
    await h.inIt((tx) =>
      tx.delete(profileGuardians).where(eq(profileGuardians.accountId, h.alexAccount)),
    );
    await expectNoSay(h);
  });
});

describe('the guardians of a child whose account is unlinked (ADR-0010 §10)', () => {
  /** Kim with a managed account, guarded by Robin, Alex and someone in no household with them. */
  const withAccount = async () => {
    const h = await guarded();
    const [outsider] = await db
      .insert(accounts)
      .values({ name: 'Pat', email: `pat-${h.householdId}@example.org`, culture: 'en-BE' })
      .returning({ id: accounts.id });
    if (!outsider) throw new Error('No account');
    const inside = [await accountOf(h, h.robin), h.alexAccount];
    const account = await managedTestAccount(db, { guardians: [...inside, outsider.id] });
    await h.inIt(async (tx) => {
      await tx.delete(profileGuardians).where(eq(profileGuardians.memberId, h.kim));
      await tx.update(members).set({ accountId: account }).where(eq(members.id, h.kim));
    });
    return { ...h, account, inside };
  };
  const unlink = (h: Guarded) => unlinkAccount({ ...h.head, queue }, { member: h.kim });
  const guarding = async (h: Guarded) =>
    (await guardians(h)).map(({ accountId }) => accountId).sort();

  it('guard the profile again if they belong to the household, and the account as before', async () => {
    const h = await withAccount();
    expect(await unlink(h)).toEqual({ ok: true });
    expect(await guarding(h)).toEqual(h.inside.sort());
    const ofAccount = eq(accountGuardians.childId, h.account);
    expect(await db.$count(accountGuardians, ofAccount)).toBe(3);
    // So one of them can't change or delete it alone (ADR-0029).
    expect(await correct(h, { birthDate: '2015-03-01', version: 2 })).toEqual(refused);
  });

  it('don’t include one who left the household before', async () => {
    const h = await withAccount();
    expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toEqual({ ok: true });
    expect(await unlink(h)).toEqual({ ok: true });
    expect(await guarding(h)).toEqual([await accountOf(h, h.robin)]);
  });
});

describe('the end of a guardianship (ADR-0029)', () => {
  const told = (h: Guarded) =>
    h.inIt((tx) =>
      tx
        .select({
          to: notifications.memberId,
          subject: notifications.subjectId,
          push: notifications.pushAfter,
          email: notifications.emailAfter,
        })
        .from(notifications)
        .where(eq(notifications.kind, 'guardianship.ended')),
    );

  it('comes at 18, when any head can choose Adult, and the other guardians are told in the app', async () => {
    // 18 today.
    const h = await guarded('2008-10-08');
    expect(await correct(h, { birthDate: '2008-10-09' })).toEqual(refused);
    expect(await correct(h, { role: 'adult', birthDate: '2008-10-08' })).toEqual({ ok: true });
    expect(await kimNow(h)).toEqual({ name: 'Kim', role: 'adult', birthDate: null });
    expect(await guardians(h)).toEqual([]);
    expect(await told(h)).toEqual([{ to: h.alex, subject: h.kim, push: null, email: null }]);
    const listed = await householdNotifications({ ...h.adult, flags: { isOn: () => false } });
    expect(listed.ok && listed.notifications[0]).toMatchObject({
      about: { kind: 'guardianship.ended', member: 'Kim' },
    });
  });

  it('comes with a birth date corrected to 18 or older, whichever role is chosen', async () => {
    for (const role of ['child', 'adult']) {
      const h = await guarded();
      await leaveHousehold(h.adult, { shownAs: 'name' });
      expect(await correct(h, { role, birthDate: '2008-10-08' })).toEqual({ ok: true });
      expect(await kimNow(h)).toEqual({ name: 'Kim', role: 'adult', birthDate: null });
      expect(await guardians(h)).toEqual([]);
      // Alex isn't in the household any more, and Robin did it.
      expect(await told(h)).toEqual([]);
    }
  });
});
