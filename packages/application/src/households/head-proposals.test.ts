import {
  accounts,
  activityLog,
  credentials,
  headProposals,
  members,
  notifications,
  passkeys,
  type Database,
} from '@householdr/db';
import { idleQueue, testDatabase } from '@householdr/db/testing';
import { eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closedQuestions } from '../notifications/about';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { lockWaits, managedTestAccount } from '../testing';
import { householdActivity } from './activity';
import { leaveHousehold, leaveOptions } from './leave';
import {
  mayRemoveAccountPasskey,
  membership,
  viewHousehold,
  type HouseholdContext,
} from './membership';
import {
  answerHeadProposal,
  memberToPropose,
  proposeHead,
  withdrawHeadProposal,
} from './propose-head';
import { removeMember } from './remove-member';
import { stepDown, stepDownOptions } from './step-down';

// Proposing a member as head, and stepping down (ADR-0010 §3, ADR-0018 §4, with their
// clarifications), on a real database (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

/** Signed in in the last 10 minutes, or not. */
const recently = (context: HouseholdContext, recentSignIn = true) => ({
  queue: idleQueue,
  ...context,
  recentSignIn,
});

/** Gives `account` a passkey, so two factors, and returns its id. */
const addPasskey = async (account: string) => {
  const [key] = await db
    .insert(passkeys)
    .values({
      userId: account,
      publicKey: 'a-key',
      credentialID: crypto.randomUUID(),
      counter: 0,
      deviceType: 'singleDevice',
      backedUp: false,
    })
    .returning({ id: passkeys.id });
  if (!key) throw new Error('No passkey');
  return key.id;
};

/** `account`'s membership of `h` as the guard finds it now. */
const as = async (h: PlannedHousehold, account: string) => {
  const member = await membership({ db, clock: h.clock }, account, h.householdId);
  if (!member) throw new Error('Not a member');
  return { db, clock: h.clock, queue: idleQueue, householdId: h.householdId, member };
};

/** Robin, the only head, and Alex and Sam, adults with an account; each account by name. */
const household = async (options: Parameters<typeof plannedHousehold>[1] = {}) => {
  const h = await plannedHousehold(db, options);
  const [sams] = await db
    .insert(accounts)
    .values({ name: 'sam', email: `sam-${crypto.randomUUID()}@example.org`, culture: 'en-BE' })
    .returning({ id: accounts.id });
  if (!sams) throw new Error('No account');
  await h.inIt((tx) =>
    tx.insert(members).values({
      householdId: h.householdId,
      name: 'Sam',
      role: 'adult',
      accountId: sams.id,
      joinedAt: new Date('2026-10-03T00:00:00Z'),
    }),
  );
  const [alexs] = await h.inIt((tx) =>
    tx.select({ id: members.accountId }).from(members).where(eq(members.id, h.alex)),
  );
  if (!alexs?.id) throw new Error('No account');
  const sam = await as(h, sams.id);
  return { ...h, sam, account: { alex: alexs.id, sam: sams.id } };
};
type Household = Awaited<ReturnType<typeof household>>;

/** The current members' roles, by name. */
const roles = async (h: PlannedHousehold) =>
  Object.fromEntries(
    (
      await h.inIt((tx) =>
        tx
          .select({ name: members.name, role: members.role })
          .from(members)
          .where(isNull(members.leftAt)),
      )
    ).map(({ name, role }) => [name, role]),
  );

const proposals = (h: PlannedHousehold) => h.inIt((tx) => tx.select().from(headProposals));

/** The one proposal that waits. */
const waiting = async (h: PlannedHousehold) => {
  const [only, ...others] = await proposals(h);
  if (!only || others.length > 0) throw new Error('Not one proposal');
  return only.id;
};

/** Those told that they were asked to become head. */
const told = async (h: PlannedHousehold) =>
  (
    await h.inIt((tx) =>
      tx.select().from(notifications).where(eq(notifications.kind, 'head.proposed')),
    )
  ).map(({ memberId }) => memberId);

/** Robin proposes Alex, who has two factors. */
const proposed = async (options: Parameters<typeof plannedHousehold>[1] = {}) => {
  const h = await household(options);
  await addPasskey(h.account.alex);
  expect(await proposeHead(recently(h.head), { member: h.alex })).toEqual({ ok: true });
  return { h, alex: await as(h, h.account.alex), proposal: await waiting(h) };
};

/** Makes Alex a head beside Robin. */
const twoHeads = async () => {
  const { h, alex, proposal } = await proposed();
  expect(await answerHeadProposal(alex, { proposal, answer: 'accept' })).toEqual({ ok: true });
  return { h, alex: await as(h, h.account.alex) };
};

describe('proposeHead (ADR-0010 §3, clarification)', () => {
  it('asks the adult, tells them once, and makes nobody head yet', async () => {
    const { h, alex, proposal } = await proposed();
    expect(await roles(h)).toEqual({ Robin: 'head', Alex: 'adult', Sam: 'adult' });
    expect(await told(h)).toEqual([h.alex]);
    expect(await viewHousehold(alex)).toMatchObject({
      askedAsHead: { proposal, by: 'Robin', stepsDown: false, needsTwoFactors: false },
    });
    // Asked again, the question that waits stays.
    expect(await proposeHead(recently(h.head), { member: h.alex })).toEqual({ ok: true });
    expect(await waiting(h)).toBe(proposal);
    expect(await told(h)).toEqual([h.alex]);
  });

  it('is seen only by heads and whoever is asked (ADR-0018 §7)', async () => {
    const { h, proposal } = await proposed();
    const seen = async (context: HouseholdContext) => {
      const view = await viewHousehold(context);
      if (!view.ok) throw new Error('Not shown');
      return {
        asked: view.askedAsHead,
        listed: view.members.flatMap(({ headProposal }) => headProposal?.id ?? []),
        proposable: view.members.filter((member) => member.proposable).map(({ name }) => name),
      };
    };
    expect(await seen(h.head)).toEqual({ asked: null, listed: [proposal], proposable: ['Sam'] });
    expect(await seen(h.sam)).toEqual({ asked: null, listed: [], proposable: [] });
  });

  it('needs a recent sign-in (ADR-0010 §6)', async () => {
    const h = await household();
    const old = recently(h.head, false);
    expect(await memberToPropose(old, { member: h.alex })).toEqual({
      ok: true,
      household: 'Ash Lane',
      name: 'Alex',
      confirm: true,
    });
    expect(await proposeHead(old, { member: h.alex })).toEqual({ ok: false, error: 'not-recent' });
    expect(await proposals(h)).toEqual([]);
  });

  it('is for heads with two factors, about adults with an account', async () => {
    const h = await household();
    const refused = { ok: false, error: 'not-allowed' };
    const keyless = { ...h.head, member: { ...h.head.member, twoFactor: false } };
    for (const context of [h.adult, keyless]) {
      expect(await proposeHead(recently(context), { member: h.sam.member.id })).toEqual(refused);
      expect(await memberToPropose(recently(context), { member: h.sam.member.id })).toEqual(
        refused,
      );
    }
    const [kim] = await h.inIt((tx) =>
      tx
        .insert(members)
        .values({ householdId: h.householdId, name: 'Kim', role: 'adult' })
        .returning({ id: members.id }),
    );
    expect(await proposeHead(recently(h.head), { member: kim?.id })).toEqual(refused);
    expect(await proposeHead(recently(h.head), { member: h.robin })).toEqual(refused);
    expect(await proposeHead(recently(h.head), { member: crypto.randomUUID() })).toEqual({
      ok: false,
      error: 'not-found',
    });
    expect(await proposeHead(recently(h.head), { member: 'x' })).toEqual({
      ok: false,
      error: 'not-found',
    });
  });

  it('is refused to a head who stepped down since their request came in', async () => {
    const { h } = await twoHeads();
    expect(await stepDown(recently(h.head), { expected: 'at once' })).toMatchObject({ ok: true });
    // `h.head` still says head, as the guard found them before.
    expect(await proposeHead(recently(h.head), { member: h.sam.member.id })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
  });

  it('can’t be made from, or about, another household (TEST-4, ADR-0008 §9)', async () => {
    const { proposal } = await proposed();
    const birch = await household();
    const ash = await household();
    expect(await proposeHead(recently(birch.head), { member: ash.alex })).toEqual({
      ok: false,
      error: 'not-found',
    });
    expect(await answerHeadProposal(birch.adult, { proposal, answer: 'accept' })).toEqual({
      ok: false,
      error: 'gone',
    });
    expect(await withdrawHeadProposal(birch.head, { proposal })).toEqual({ ok: true });
  });
});

describe('answerHeadProposal (ADR-0010 §3, clarification)', () => {
  it('makes them head once they accept, which the log shows as done by who asked', async () => {
    const { h, alex, proposal } = await proposed();
    expect(await answerHeadProposal(alex, { proposal, answer: 'accept' })).toEqual({ ok: true });
    expect(await roles(h)).toEqual({ Robin: 'head', Alex: 'head', Sam: 'adult' });
    expect(await proposals(h)).toEqual([]);
    const activity = await householdActivity(h.sam);
    expect(activity).toMatchObject({
      ok: true,
      entries: [{ action: 'member.promoted', actor: 'Robin', subject: 'Alex' }],
    });
  });

  it('is logged before the household starts too (ADR-0018 §5, clarification)', async () => {
    const { h, alex, proposal } = await proposed({ started: null });
    expect(await answerHeadProposal(alex, { proposal, answer: 'accept' })).toEqual({ ok: true });
    const logged = await h.inIt((tx) => tx.select().from(activityLog));
    expect(logged).toMatchObject([
      { action: 'member.promoted', actorId: h.robin, subjectId: h.alex },
    ]);
  });

  it('waits for two factors, as the account has them now', async () => {
    const h = await household();
    await proposeHead(recently(h.head), { member: h.alex });
    const proposal = await waiting(h);
    expect(await viewHousehold(h.adult)).toMatchObject({ askedAsHead: { needsTwoFactors: true } });
    // What the request says of them doesn't count.
    const claims = { ...h.adult, member: { ...h.adult.member, twoFactor: true } };
    expect(await answerHeadProposal(claims, { proposal, answer: 'accept' })).toEqual({
      ok: false,
      error: 'two-factors',
    });
    expect(await waiting(h)).toBe(proposal);
    // With a password, a passkey alone isn't enough (ADR-0037 §1).
    const { alex } = h.account;
    await addPasskey(alex);
    const password = { accountId: alex, providerId: 'credential', password: 'a-hash' };
    await db.insert(credentials).values({ userId: alex, ...password });
    expect(await answerHeadProposal(h.adult, { proposal, answer: 'accept' })).toEqual({
      ok: false,
      error: 'two-factors',
    });
    await db.update(accounts).set({ twoFactorEnabled: true }).where(eq(accounts.id, alex));
    expect(await answerHeadProposal(h.adult, { proposal, answer: 'accept' })).toEqual({ ok: true });
  });

  it('waits for an address of their own, where a guardian managed the account before (§7)', async () => {
    const h = await household();
    const accountId = await managedTestAccount(db);
    await addPasskey(accountId);
    await db.update(accounts).set({ birthDate: null }).where(eq(accounts.id, accountId));
    await h.inIt((tx) => tx.update(members).set({ accountId }).where(eq(members.id, h.alex)));
    expect(await proposeHead(recently(h.head), { member: h.alex })).toEqual({ ok: true });
    const answer = { proposal: await waiting(h), answer: 'accept' };
    expect(await answerHeadProposal(await as(h, accountId), answer)).toEqual({
      ok: false,
      error: 'two-factors',
    });
    expect(await viewHousehold(await as(h, accountId))).toMatchObject({
      askedAsHead: { needsTwoFactors: true },
    });
    await db
      .update(accounts)
      .set({ managed: false, email: `${accountId}@example.org`, emailVerified: true })
      .where(eq(accounts.id, accountId));
    expect(await answerHeadProposal(await as(h, accountId), answer)).toEqual({ ok: true });
  });

  it('waits for a passkey being removed, which can’t leave a head without two factors', async () => {
    const h = await household();
    const key = await addPasskey(h.account.alex);
    await proposeHead(recently(h.head), { member: h.alex });
    const proposal = await waiting(h);
    let accepting: ReturnType<typeof answerHeadProposal> | undefined;
    await db.transaction(async (tx) => {
      await tx.select().from(accounts).where(eq(accounts.id, h.account.alex)).for('update');
      expect(await mayRemoveAccountPasskey(h.account.alex, key, tx)).toBe(true);
      accepting = answerHeadProposal(h.adult, { proposal, answer: 'accept' });
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
      await tx.delete(passkeys).where(eq(passkeys.id, key));
    });
    expect(await accepting).toEqual({ ok: false, error: 'two-factors' });
    expect(await roles(h)).toMatchObject({ Alex: 'adult' });
  });

  it('changes nothing when they decline, and tells nobody', async () => {
    const { h, alex, proposal } = await proposed();
    const before = await h.inIt((tx) => tx.select().from(notifications).orderBy(notifications.id));
    expect(await answerHeadProposal(alex, { proposal, answer: 'decline' })).toEqual({ ok: true });
    expect(await roles(h)).toEqual({ Robin: 'head', Alex: 'adult', Sam: 'adult' });
    expect(await proposals(h)).toEqual([]);
    expect(await h.inIt((tx) => tx.select().from(notifications).orderBy(notifications.id))).toEqual(
      before,
    );
    expect(await h.inIt((tx) => tx.select().from(activityLog))).toEqual([]);
  });

  it('is only for whoever is asked, about the question asked', async () => {
    const { h, alex, proposal } = await proposed();
    await addPasskey(h.account.sam);
    const gone = { ok: false, error: 'gone' };
    expect(await answerHeadProposal(h.sam, { proposal, answer: 'accept' })).toEqual(gone);
    expect(await answerHeadProposal(h.head, { proposal, answer: 'accept' })).toEqual(gone);
    expect(
      await answerHeadProposal(alex, { proposal: crypto.randomUUID(), answer: 'accept' }),
    ).toEqual(gone);
    expect(await answerHeadProposal(alex, { proposal, answer: 'maybe' })).toEqual({
      ok: false,
      error: 'invalid',
    });
    expect(await roles(h)).toEqual({ Robin: 'head', Alex: 'adult', Sam: 'adult' });
  });
});

describe('a proposal that no longer holds (ADR-0010 §3, clarification)', () => {
  it('can be withdrawn by any head, and by nobody else', async () => {
    const { h, alex } = await twoHeads();
    await addPasskey(h.account.sam);
    await proposeHead(recently(h.head), { member: h.sam.member.id });
    const proposal = await waiting(h);
    expect(await withdrawHeadProposal(h.sam, { proposal })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    // Alex didn't make it.
    expect(await withdrawHeadProposal(alex, { proposal })).toEqual({ ok: true });
    expect(await withdrawHeadProposal(alex, { proposal })).toEqual({ ok: true });
    expect(await answerHeadProposal(h.sam, { proposal, answer: 'accept' })).toEqual({
      ok: false,
      error: 'gone',
    });
    expect(await roles(h)).toMatchObject({ Sam: 'adult' });
  });

  const ends: [string, (h: Household) => Promise<unknown>][] = [
    ['the head who made it leaves', (h) => leaveHousehold(h.head, { shownAs: 'name' })],
    ['the head who made it steps down', (h) => stepDown(recently(h.head), { expected: 'at once' })],
    ['whoever is asked leaves', (h) => leaveHousehold(h.sam, { shownAs: 'name' })],
    [
      'whoever is asked is removed',
      (h) => removeMember(recently(h.head), { member: h.sam.member.id }),
    ],
  ];
  it.each(ends)('goes when %s', async (_, end) => {
    const { h } = await twoHeads();
    await proposeHead(recently(h.head), { member: h.sam.member.id });
    await waiting(h);
    expect(await end(h)).toMatchObject({ ok: true });
    expect(await proposals(h)).toEqual([]);
  });

  it('goes when they become head as the last head leaves, by the rule or by name', async () => {
    for (const successor of ['', 'named']) {
      const { h } = await proposed();
      const left = await leaveHousehold(h.head, {
        shownAs: 'name',
        successor: successor && h.alex,
        expected: h.alex,
      });
      expect(left).toEqual({ ok: true });
      expect(await proposals(h)).toEqual([]);
      expect(await roles(h)).toEqual({ Alex: 'head', Sam: 'adult' });
    }
  });

  it('drops the push that asks (ADR-0014 §4, clarification)', async () => {
    const { h, proposal } = await proposed();
    const closed = () =>
      h.inIt(async (tx) => {
        const rows = await tx
          .select()
          .from(notifications)
          .where(eq(notifications.kind, 'head.proposed'));
        return (await closedQuestions(tx, rows, h.clock.now())).size;
      });
    expect(await closed()).toBe(0);
    await withdrawHeadProposal(h.head, { proposal });
    expect(await closed()).toBe(1);
  });
});

describe('stepDown (ADR-0018 §4, clarification)', () => {
  it('makes them an adult at once while another head remains, and isn’t logged', async () => {
    const { h } = await twoHeads();
    const before = await h.inIt((tx) => tx.select().from(activityLog).orderBy(activityLog.id));
    expect(await stepDownOptions(recently(h.head))).toMatchObject({
      expected: 'at once',
      successors: [],
      needsTwoFactors: false,
      confirm: false,
    });
    expect(await stepDown(recently(h.head), { expected: 'at once' })).toEqual({
      ok: true,
      waits: false,
    });
    expect(await roles(h)).toEqual({ Robin: 'adult', Alex: 'head', Sam: 'adult' });
    expect(await h.inIt((tx) => tx.select().from(activityLog).orderBy(activityLog.id))).toEqual(
      before,
    );
  });

  it('waits, for the last head, until the successor they ask accepts', async () => {
    const h = await household();
    await addPasskey(h.account.sam);
    expect(await stepDownOptions(recently(h.head))).toMatchObject({
      expected: 'successor',
      successors: [{ name: 'Alex' }, { name: 'Sam' }],
    });
    const asks = { expected: 'successor', successor: h.sam.member.id };
    expect(await stepDown(recently(h.head), asks)).toEqual({ ok: true, waits: true });
    expect(await roles(h)).toEqual({ Robin: 'head', Alex: 'adult', Sam: 'adult' });
    expect(await told(h)).toEqual([h.sam.member.id]);
    const proposal = await waiting(h);
    expect(await viewHousehold(h.sam)).toMatchObject({ askedAsHead: { stepsDown: true } });
    expect(await answerHeadProposal(h.sam, { proposal, answer: 'accept' })).toEqual({ ok: true });
    expect(await roles(h)).toEqual({ Robin: 'adult', Alex: 'adult', Sam: 'head' });
  });

  it('keeps the last head when the successor declines', async () => {
    const h = await household();
    await stepDown(recently(h.head), { expected: 'successor', successor: h.alex });
    const proposal = await waiting(h);
    expect(await answerHeadProposal(h.adult, { proposal, answer: 'decline' })).toEqual({
      ok: true,
    });
    expect(await roles(h)).toEqual({ Robin: 'head', Alex: 'adult', Sam: 'adult' });
  });

  it('replaces what the last head asked before, which can’t be accepted any more', async () => {
    const { h, alex, proposal } = await proposed();
    const gone = { ok: false, error: 'gone' };
    // The same member: accepting now does more than the earlier question said.
    await stepDown(recently(h.head), { expected: 'successor', successor: h.alex });
    expect(await answerHeadProposal(alex, { proposal, answer: 'accept' })).toEqual(gone);
    const again = await waiting(h);
    await stepDown(recently(h.head), { expected: 'successor', successor: h.sam.member.id });
    expect(await answerHeadProposal(alex, { proposal: again, answer: 'accept' })).toEqual(gone);
    expect(await proposals(h)).toMatchObject([{ memberId: h.sam.member.id, stepsDown: true }]);
  });

  it('does what the page said, or nothing', async () => {
    const { h } = await twoHeads();
    const changed = { ok: false, error: 'changed' };
    // The page said Robin was the last head.
    expect(
      await stepDown(recently(h.head), { expected: 'successor', successor: h.sam.member.id }),
    ).toEqual(changed);
    // And the other way round: Alex left since.
    await leaveHousehold(await as(h, h.account.alex), { shownAs: 'name' });
    expect(await stepDown(recently(h.head), { expected: 'at once' })).toEqual(changed);
    expect(await roles(h)).toEqual({ Robin: 'head', Sam: 'adult' });
  });

  it('never leaves the household without a head when two step down at once', async () => {
    const { h, alex } = await twoHeads();
    const results = await Promise.all(
      [h.head, alex].map((head) => stepDown(recently(head), { expected: 'at once' })),
    );
    expect(results).toContainEqual({ ok: true, waits: false });
    expect(results).toContainEqual({ ok: false, error: 'changed' });
    expect(Object.values(await roles(h)).filter((role) => role === 'head')).toHaveLength(1);
  });

  it('refuses the last head whoever can’t become head, and one without two factors', async () => {
    const h = await household();
    for (const successor of [undefined, h.robin, crypto.randomUUID()]) {
      expect(await stepDown(recently(h.head), { expected: 'successor', successor })).toEqual({
        ok: false,
        error: 'successor',
      });
    }
    const keyless = recently({ ...h.head, member: { ...h.head.member, twoFactor: false } });
    expect(await stepDownOptions(keyless)).toMatchObject({ needsTwoFactors: true });
    expect(await stepDown(keyless, { expected: 'successor', successor: h.alex })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    expect(await proposals(h)).toEqual([]);
  });

  it('is only for heads, after a recent sign-in', async () => {
    const h = await household();
    const refused = { ok: false, error: 'not-allowed' };
    expect(await stepDownOptions(recently(h.adult))).toEqual(refused);
    expect(await stepDown(recently(h.adult), { expected: 'at once' })).toEqual(refused);
    const old = recently(h.head, false);
    expect(await stepDownOptions(old)).toMatchObject({ confirm: true });
    expect(await stepDown(old, { expected: 'successor', successor: h.alex })).toEqual({
      ok: false,
      error: 'not-recent',
    });
    expect(await stepDown(recently(h.head), { expected: 'soon' })).toEqual({
      ok: false,
      error: 'invalid',
    });
  });
});

describe('leaving, once someone else became head (ADR-0018 §2, clarification)', () => {
  it('does what the page said, or shows it again', async () => {
    const { h, alex, proposal } = await proposed();
    // Robin's leave page says Alex becomes head by the rule; then Alex accepts being one.
    const page = await leaveOptions(h.head);
    if (!page.ok) throw new Error('No page');
    expect(page.expected).toBe(h.alex);
    await answerHeadProposal(alex, { proposal, answer: 'accept' });
    const leaving = { shownAs: 'name', expected: page.expected };
    expect(await leaveHousehold(h.head, leaving)).toEqual({ ok: false, error: 'changed' });
    expect(await leaveOptions(h.head)).toMatchObject({ successors: null, expected: '' });
  });
});
