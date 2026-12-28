import {
  accountGuardians,
  accounts,
  assignments,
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
import { managedTestAccount, recordingLogger } from '../testing';
import { householdActivity } from './activity';
import { correctProfile } from './correct-profile';
import { deleteProfile, profileToDelete } from './delete-profile';
import { makeGrownAdultsIn } from './coming-of-age';
import { deleteFormerNames } from './former-names';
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
const guardians = (h: Guarded) =>
  h.inIt((tx) => tx.select().from(profileGuardians).where(eq(profileGuardians.memberId, h.kim)));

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

    // Also once the profile that account had is made a child's.
    const profile = { member: member.id, name: 'Alex', role: 'child', birthDate: '2016-03-01' };
    const sent = { ...profile, consent: true, version: 2 };
    expect(await correctProfile({ ...returned.head, consentText }, sent)).toEqual({ ok: true });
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

describe('the say of guardians after a child’s account is unlinked (ADR-0010 §10, ADR-0029)', () => {
  /** Kim with a managed account, which the guardians of the profile guard too. */
  const withAccount = async () => {
    const h = await guarded();
    const both = [await accountOf(h, h.robin), h.alexAccount];
    const account = await managedTestAccount(db, { guardians: both });
    await h.inIt((tx) =>
      tx.update(members).set({ accountId: account }).where(eq(members.id, h.kim)),
    );
    return { ...h, account };
  };
  const unlink = (h: Guarded, member: string) => unlinkAccount({ ...h.head, queue }, { member });
  /** That correcting Kim's profile without an account gives `result`. */
  const expectCorrecting = async (h: Guarded, result: unknown) => {
    h.clock.advance({ hours: 1 });
    expect(await unlink(h, h.kim)).toEqual({ ok: true });
    expect(await correct(h, { birthDate: '2015-03-01', version: 2 })).toEqual(result);
  };

  it('is there, and they keep guarding the account', async () => {
    const h = await withAccount();
    await expectCorrecting(h, refused);
    const ofAccount = eq(accountGuardians.childId, h.account);
    expect(await db.$count(accountGuardians, ofAccount)).toBe(2);
  });

  it('is there for one whom a head removed before', async () => {
    const h = await withAccount();
    expect(await removeMember(h.head, { member: h.alex })).toEqual({ ok: true });
    await expectCorrecting(h, refused);
  });

  it('is there for one whose own account was unlinked before', async () => {
    const h = await withAccount();
    expect(await unlink(h, h.alex)).toEqual({ ok: true });
    await expectCorrecting(h, refused);
  });

  it('isn’t there for one who left themself before', async () => {
    const h = await withAccount();
    expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toEqual({ ok: true });
    await expectCorrecting(h, { ok: true });
  });
});

describe('a former child’s profile (ADR-0012 §5, clarification)', () => {
  /** Kim, whose account is gone, removed by Robin. */
  const removedKim = async (birthDate?: string) => {
    const h = await guarded(birthDate);
    await h.inIt((tx) => tx.update(members).set({ hadAccount: true }).where(eq(members.id, h.kim)));
    expect(await removeMember(h.head, { member: h.kim })).toEqual({ ok: true });
    return h;
  };
  /** What the nightly job leaves of Kim's profile. */
  const nextNight = async (h: Guarded) => {
    await deleteFormerNames({ db, clock: h.clock, logger: recordingLogger() });
    return kimNow(h);
  };
  const kept = { name: 'Kim', role: 'child', birthDate: '2016-03-01' };
  const gone = { name: '', role: 'adult', birthDate: null };

  it('is kept while another guardian decides about it, and goes the night after they left', async () => {
    const h = await removedKim();
    expect(await nextNight(h)).toEqual(kept);
    expect(await guardians(h)).toHaveLength(2);
    expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toEqual({ ok: true });
    expect(await nextNight(h)).toEqual(gone);
    expect(await guardians(h)).toEqual([]);
  });

  it('goes the night after the other guardian’s account is deleted', async () => {
    const h = await removedKim();
    expect(await nextNight(h)).toEqual(kept);
    await db.delete(accounts).where(eq(accounts.id, h.alexAccount));
    expect(await nextNight(h)).toEqual(gone);
  });

  it('goes when they turn 18', async () => {
    // 18 tomorrow.
    const h = await removedKim('2008-10-09');
    expect(await nextNight(h)).toEqual({ ...kept, birthDate: '2008-10-09' });
    h.clock.advance({ hours: 24 });
    await makeGrownAdultsIn({ db, clock: h.clock }, h.householdId);
    expect(await nextNight(h)).toEqual(gone);
  });

  it('goes within a day when only the head who removed them guarded it', async () => {
    const h = await guarded();
    const alexs = eq(profileGuardians.accountId, h.alexAccount);
    await h.inIt((tx) => tx.delete(profileGuardians).where(alexs));
    await h.inIt((tx) => tx.update(members).set({ hadAccount: true }).where(eq(members.id, h.kim)));
    await removeMember(h.head, { member: h.kim });
    expect(await nextNight(h)).toEqual(gone);
  });

  it('is kept while anyone decides about it once the log no longer says who removed them', async () => {
    const h = await guarded();
    // Only Alex guards Kim, and is the head who removes them.
    const robins = eq(profileGuardians.accountId, await accountOf(h, h.robin));
    await h.inIt(async (tx) => {
      await tx.delete(profileGuardians).where(robins);
      await tx.update(members).set({ hadAccount: true }).where(eq(members.id, h.kim));
      await tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex));
    });
    const alex = { ...h.head, member: { ...h.head.member, id: h.alex } };
    expect(await removeMember(alex, { member: h.kim })).toEqual({ ok: true });
    await h.inIt((tx) => tx.delete(assignments).where(eq(assignments.memberId, h.alex)));
    await h.inIt((tx) => tx.delete(members).where(eq(members.id, h.alex)));
    expect(await nextNight(h)).toEqual(kept);
    await h.inIt((tx) => tx.delete(profileGuardians));
    expect(await nextNight(h)).toEqual(gone);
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
