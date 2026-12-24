import { membership } from '@householdr/application';
import { lockWaits, managedTestAccount, recordingLogger } from '@householdr/application/testing';
import {
  accountEmails,
  accountGuardians,
  accounts,
  households,
  inHousehold,
  members,
  plans,
  profileGuardians,
  type JobQueue,
  type Jobs,
} from '@householdr/db';
import { eq, isNotNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  accountEmailSent,
  forgetAccountEmail,
  passToGuardians,
  prepareAccountEmail,
} from './account-emails';
import { deleteInactiveAccounts } from './inactive-accounts';
import { liftSuspension, suspendAccount, useAccount } from './suspension';
import {
  addTestChild,
  createTestAccount,
  startTestQueue,
  testAccounts,
  testSignInContext,
} from './testing';

// Accounts nobody used for 24 months (ADR-0012 §5, clarifications), on a real database of its own for
// each test (TEST-11), as the job looks at every account there is.

let test: Awaited<ReturnType<typeof testSignInContext>>;
let context: Awaited<ReturnType<typeof testSignInContext>>['context'];
let queue: JobQueue;
beforeEach(async () => {
  test = await testSignInContext();
  context = test.context;
  queue = await startTestQueue(context.db);
});
afterEach(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

let next = 0;
/** A new account, last used 24 months ago today, on 8 October 2024, unless said. */
const unused = async (lastUsedOn = '2024-10-08') => {
  const email = `person-${String(++next)}@example.org`;
  const id = await createTestAccount(context.auth, { email, password: 'correct horse' });
  await context.db.update(accounts).set({ lastUsedOn }).where(eq(accounts.id, id));
  return { id, email };
};

const night = async () => {
  const logger = recordingLogger();
  await deleteInactiveAccounts({ ...context, queue, logger });
  return logger.lines;
};

const pass = (days: number) => {
  context.clock.advance({ hours: days * 24 });
};

const isThere = async (id: string) =>
  (await context.db.$count(accounts, eq(accounts.id, id))) === 1;

/** The accounts a warning waits to be sent to. */
const waiting = async () =>
  (await context.db.select({ to: accountEmails.accountId }).from(accountEmails)).map(
    ({ to }) => to,
  );

/** Sends the warnings that wait, as the worker does, or drops them as after their last try. */
const mail = async ({ arrives = true } = {}) => {
  const said = [];
  for (const { id } of await context.db.select({ id: accountEmails.id }).from(accountEmails)) {
    const email = await prepareAccountEmail(context, id);
    if (email) said.push(email);
    if (email && arrives) await accountEmailSent(context, id, email);
    else await forgetAccountEmail(context, id);
  }
  return said;
};

/** An account whose holder was warned today, on 8 October 2026: it is deleted on 8 November. */
const warned = async () => {
  const account = await unused();
  await night();
  expect(await mail()).toMatchObject([
    { kind: 'account-inactive', to: account.email, culture: 'en-BE', deletionDay: '2026-11-08' },
  ]);
  return account;
};

/** The household, just founded, of the account at `email`, its head. */
const founding = async (email: string) => {
  const setup = await testAccounts(test.url);
  return setup.addHousehold(email, 'Ash Lane').finally(setup.close);
};

describe('the warning that an unused account is deleted (ADR-0012 §5)', () => {
  it('goes to its holder, 24 months after they last used it and not a day sooner', async () => {
    const account = await unused('2024-10-09');
    await night();
    expect(await waiting()).toEqual([]);
    pass(1);
    await night();
    expect(await waiting()).toEqual([account.id]);
  });

  it('waits a day for an account last used on 29 February', async () => {
    const account = await unused('2028-02-29');
    context.clock.advance(context.clock.now().until('2030-02-28T08:00:00Z'));
    await night();
    expect(await waiting()).toEqual([]);
    pass(1);
    await night();
    expect(await waiting()).toEqual([account.id]);
  });

  it('goes once, also when the job runs again or twice at once', async () => {
    const account = await unused();
    await Promise.all([night(), night()]);
    await night();
    expect(await waiting()).toEqual([account.id]);
    await mail();
    await night();
    expect(await waiting()).toEqual([]);
  });

  it('isn’t sent any more once they used it', async () => {
    const account = await unused();
    await night();
    await useAccount(context, account.id);
    expect(await mail()).toEqual([]);
  });

  it('goes to no suspended account, whose days stand still (ADR-0018 §8)', async () => {
    const account = await unused();
    const why = { account: account.id, reason: 'taken-over', caseNumber: '1' };
    expect(await suspendAccount(context, why, { preview: false })).toMatchObject({ ok: true });
    await context.db.delete(accountEmails);
    await night();
    expect(await waiting()).toEqual([]);
  });
});

describe('deleting an unused account (ADR-0012 §5, clarifications)', () => {
  it('happens on the day its holder was told, after 30 whole days, for it alone', async () => {
    const other = await unused('2026-10-08');
    const account = await warned();
    pass(30);
    await night();
    expect(await isThere(account.id)).toBe(true);
    pass(1);
    await Promise.all([night(), night()]);
    expect(await isThere(account.id)).toBe(false);
    expect(await isThere(other.id)).toBe(true);
  });

  it('doesn’t happen when they used it, even on the last day, and starts over', async () => {
    const account = await warned();
    pass(30);
    await useAccount(context, account.id);
    pass(1);
    await night();
    expect(await isThere(account.id)).toBe(true);
    // 24 months on, they are warned again before anything else.
    pass(731);
    await night();
    expect(await isThere(account.id)).toBe(true);
    expect(await waiting()).toEqual([account.id]);
  });

  it('never happens without an e-mail that was sent, which is tried again every week', async () => {
    const account = await unused();
    expect(await night()).toEqual([]);
    await mail({ arrives: false });
    pass(6);
    await night();
    expect(await waiting()).toEqual([]);
    pass(1);
    // For the operator: how many, never whose.
    expect(await night()).toEqual([
      { level: 'warn', event: 'inactive-accounts.not-warned', fields: { accounts: 1 } },
    ]);
    await mail({ arrives: false });
    pass(400);
    await night();
    expect(await isThere(account.id)).toBe(true);
    // Sent at last, its 30 days start then.
    expect(await mail()).toMatchObject([{ deletionDay: '2027-12-20' }]);
    pass(30);
    await night();
    expect(await isThere(account.id)).toBe(true);
    pass(1);
    await night();
    expect(await isThere(account.id)).toBe(false);
  });

  it('catches up after the worker was down for two months, on who was warned', async () => {
    const account = await warned();
    const late = await unused();
    pass(61);
    await night();
    expect(await isThere(account.id)).toBe(false);
    // Not warned before: only warned now.
    expect(await isThere(late.id)).toBe(true);
    expect(await waiting()).toEqual([late.id]);
  });

  it('starts over after a suspension, however long ago they were warned', async () => {
    const account = await warned();
    const why = { account: account.id, reason: 'taken-over', caseNumber: '1' };
    await suspendAccount(context, why, { preview: false });
    pass(60);
    await night();
    expect(await isThere(account.id)).toBe(true);
    await liftSuspension(context, { account: account.id });
    await night();
    pass(31);
    await night();
    expect(await isThere(account.id)).toBe(true);
  });

  it('sees that they used it while it waited for the account', async () => {
    const account = await warned();
    pass(31);
    let running: Promise<unknown> = Promise.resolve();
    await context.db.transaction(async (tx) => {
      await tx
        .update(accounts)
        .set({ lastUsedOn: '2026-11-08', warningQueuedOn: null, deletionDay: null })
        .where(eq(accounts.id, account.id));
      running = night();
      await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(1);
    });
    await running;
    expect(await isThere(account.id)).toBe(true);
  });

  it('passes the last head’s role on, and leaves a record without a name, as deleting it does', async () => {
    const [robin, sam] = [await unused(), await unused('2026-10-08')];
    const householdId = await founding(robin.email);
    await inHousehold(context.db, householdId, (tx) =>
      tx.insert(members).values({ householdId, name: 'Sam', role: 'adult', accountId: sam.id }),
    );
    // A published week, so the history keeps them.
    const at = new Date();
    const [weekStart, weekEnd] = ['2026-10-05', '2026-10-11'];
    const published = { status: 'published', draftedAt: at, publishedAt: at } as const;
    await inHousehold(context.db, householdId, (tx) =>
      tx.insert(plans).values({ householdId, weekStart, weekEnd, ...published }),
    );
    await night();
    await mail();
    pass(31);
    await night();
    expect(await isThere(robin.id)).toBe(false);
    expect(await membership(context, sam.id, householdId)).toMatchObject({ role: 'head' });
    // Shown as “Former member”, and nobody can change that any more (ADR-0012 §5, clarification).
    const left = await inHousehold(context.db, householdId, (tx) =>
      tx.select().from(members).where(isNotNull(members.leftAt)),
    );
    expect(left).toMatchObject([{ name: '', showsName: false, formerAccountId: null }]);
  });

  it('closes a household nobody else can open, and one that fails keeps no other waiting', async () => {
    const [robin, noor] = [await unused(), await unused()];
    const householdId = await founding(robin.email);
    await addTestChild(context.db, householdId);
    const broken = await founding(noor.email);
    await inHousehold(context.db, broken, (tx) =>
      tx.update(households).set({ timeZone: 'Nowhere/None' }),
    );
    await night();
    await mail();
    pass(31);
    await expect(night()).rejects.toThrow('inactive-accounts.failed: 1 of 2 accounts');
    expect(await isThere(noor.id)).toBe(true);
    expect(await isThere(robin.id)).toBe(false);
    const [row] = await inHousehold(context.db, householdId, (tx) => tx.select().from(households));
    expect(row?.closedAt).not.toBeNull();
    // Mia, a child in it, is told a day later (ADR-0035).
    const telling = await queue.findJobs<Jobs['household-closed-email']>('household-closed-email');
    const closedAt = row?.closedAt?.toISOString();
    expect(telling.map(({ data }) => data)).toMatchObject([{ household: householdId, closedAt }]);
  });
});

describe('an unused account of a child (ADR-0033, ADR-0010 §10)', () => {
  /** Mia's managed account of `guardians`, last used 24 months ago today unless said. */
  const mia = async (guardians: { id: string }[], lastUsedOn = '2024-10-08') => {
    const id = await managedTestAccount(context.db, { guardians: guardians.map((g) => g.id) });
    await context.db.update(accounts).set({ lastUsedOn }).where(eq(accounts.id, id));
    return id;
  };

  /** Sends what waits as the worker does, each about a managed account to its guardians. */
  const deliver = async ({ arrives = true } = {}) => {
    for (const { id } of await context.db.select({ id: accountEmails.id }).from(accountEmails)) {
      await passToGuardians({ db: context.db, queue }, id);
    }
    return mail({ arrives });
  };

  it('is told to each of its guardians, without a name, and deleted after 30 whole days', async () => {
    const [robin, sam] = [await unused('2026-10-08'), await unused('2026-10-08')];
    const child = await mia([robin, sam]);
    await night();
    const said = await deliver();
    expect(said).toHaveLength(2);
    for (const { email } of [robin, sam]) {
      expect(said).toContainEqual({
        ...{ kind: 'child-inactive', to: email, account: child, culture: 'en-BE' },
        ...{ deletionDay: '2026-11-08', keep: 'https://householdr.example.org/children' },
      });
    }
    pass(30);
    await night();
    expect(await isThere(child)).toBe(true);
    pass(1);
    await night();
    expect(await isThere(child)).toBe(false);
    expect(await isThere(robin.id)).toBe(true);
    expect(await isThere(sam.id)).toBe(true);
  });

  it('leaves the profile in its household, which the guardian there keeps guarding', async () => {
    const robin = await unused('2026-10-08');
    const householdId = await founding(robin.email);
    const child = await addTestChild(context.db, householdId, [robin.id]);
    await context.db
      .update(accounts)
      .set({ lastUsedOn: '2024-10-08' })
      .where(eq(accounts.id, child));
    await night();
    await deliver();
    pass(31);
    await night();
    expect(await isThere(child)).toBe(false);
    const [profiles, guards] = await inHousehold(context.db, householdId, async (tx) => [
      await tx.select().from(members).where(eq(members.role, 'child')),
      await tx.select().from(profileGuardians),
    ]);
    expect(profiles).toMatchObject([{ name: 'Mia', accountId: null, leftAt: null }]);
    expect(guards).toMatchObject([{ memberId: profiles[0]?.id, accountId: robin.id }]);
  });

  it('stays when the child used it, also while the e-mail was on its way', async () => {
    const robin = await unused('2026-10-08');
    const child = await mia([robin]);
    await night();
    const [{ id: waits } = { id: '' }] = await context.db.select().from(accountEmails);
    await passToGuardians({ db: context.db, queue }, waits);
    const [row] = await context.db.select().from(accountEmails);
    const email = await prepareAccountEmail(context, row?.id ?? '');
    if (!email) throw new Error('No e-mail');
    await useAccount(context, child);
    await accountEmailSent(context, row?.id ?? '', email);
    pass(31);
    await night();
    expect(await isThere(child)).toBe(true);
    // Used before it is made, none is sent.
    const other = await mia([robin]);
    await night();
    await useAccount(context, other);
    expect(await deliver()).toEqual([]);
  });

  it('sees that the child signed in while it waited for the account', async () => {
    const child = await mia([await unused('2026-10-08')]);
    await night();
    await deliver();
    pass(31);
    let running: Promise<unknown> = Promise.resolve();
    await context.db.transaction(async (tx) => {
      await tx
        .update(accounts)
        .set({ lastUsedOn: '2026-11-08', warningQueuedOn: null, deletionDay: null })
        .where(eq(accounts.id, child));
      running = night();
      await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(1);
    });
    await running;
    expect(await isThere(child)).toBe(true);
  });

  it('stays while no e-mail about it was sent, or nobody guards it', async () => {
    const robin = await unused('2026-10-08');
    const child = await mia([robin]);
    // Still managed at 18: no birth date and no guardians any more, and no address yet.
    const grown = await mia([]);
    await context.db.update(accounts).set({ birthDate: null }).where(eq(accounts.id, grown));
    // As if someone was told of that one, too.
    const told = { warningQueuedOn: '2026-09-07', deletionDay: '2026-10-08' };
    await context.db.update(accounts).set(told).where(eq(accounts.id, grown));
    await night();
    expect(await waiting()).toEqual([child]);
    await deliver({ arrives: false });
    pass(60);
    expect(await night()).toMatchObject([{ event: 'inactive-accounts.not-warned' }]);
    expect(await isThere(child)).toBe(true);
    expect(await isThere(grown)).toBe(true);
    // Nor is someone told who guards it no more.
    await context.db.delete(accountEmails);
    pass(7);
    await night();
    const [row] = await context.db.select().from(accountEmails);
    await passToGuardians({ db: context.db, queue }, row?.id ?? '');
    await context.db.delete(accountGuardians).where(eq(accountGuardians.childId, child));
    expect(await mail()).toEqual([]);
  });

  it('keeps its guardian, who is never inactive while it is used', async () => {
    const [robin, alone] = [await unused(), await unused()];
    const child = await mia([robin], '2024-10-09');
    await night();
    expect(await waiting()).toEqual([alone.id]);
    await context.db.delete(accountEmails);
    // Once the child doesn't use it either, both go, the child's account first.
    pass(1);
    await night();
    expect((await waiting()).sort()).toEqual([child, robin.id].sort());
    await deliver();
    pass(31);
    await night();
    expect(await isThere(child)).toBe(false);
    expect(await isThere(robin.id)).toBe(false);
  });

  it('goes before its guardian, whichever of them was told first, and every one they guard', async () => {
    const robin = await unused();
    const [mias, bens] = [await mia([robin]), await mia([robin])];
    await night();
    await deliver();
    // As if the e-mail about Ben's account was sent a day later than the others.
    await context.db
      .update(accounts)
      .set({ deletionDay: '2026-11-09' })
      .where(eq(accounts.id, bens));
    pass(31);
    await night();
    expect(await isThere(mias)).toBe(false);
    expect(await isThere(bens)).toBe(true);
    expect(await isThere(robin.id)).toBe(true);
    pass(1);
    await night();
    expect(await isThere(bens)).toBe(false);
    expect(await isThere(robin.id)).toBe(false);
  });

  it('counts a guardian’s warning no more once the child used it', async () => {
    const robin = await unused();
    const child = await mia([robin]);
    await night();
    await deliver();
    await useAccount(context, child);
    pass(31);
    await night();
    expect(await isThere(robin.id)).toBe(true);
    // 24 months after the child's last use, the guardian is warned anew, not deleted.
    pass(731);
    await night();
    expect(await isThere(robin.id)).toBe(true);
    expect((await waiting()).sort()).toEqual([child, robin.id].sort());
  });

  it('is the child’s own like an adult’s once it is, but their profile stays', async () => {
    const head = await unused('2026-10-08');
    const householdId = await founding(head.email);
    const kim = await unused();
    const birthDate = '2012-03-02';
    await context.db.update(accounts).set({ birthDate }).where(eq(accounts.id, kim.id));
    await inHousehold(context.db, householdId, (tx) =>
      tx
        .insert(members)
        .values({ householdId, name: 'Kim', role: 'child', birthDate, accountId: kim.id }),
    );
    await night();
    expect(await deliver()).toMatchObject([
      { kind: 'account-inactive', to: kim.email, child: true },
    ]);
    pass(31);
    await night();
    expect(await isThere(kim.id)).toBe(false);
    const profiles = await inHousehold(context.db, householdId, (tx) =>
      tx.select().from(members).where(eq(members.role, 'child')),
    );
    expect(profiles).toMatchObject([{ name: 'Kim', accountId: null, leftAt: null }]);
  });
});
