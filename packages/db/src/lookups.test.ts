import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accounts, suspensions } from './auth-schema';
import { inHousehold, type Database } from './connection';
import {
  accountDataHouseholds,
  accountHouseholds,
  childConsentHouseholds,
  closedHouseholds,
  deletedProfileHouseholds,
  householdPaused,
  invitationHousehold,
  openHouseholds,
  startedHouseholds,
  unopenedHouseholds,
} from './lookups';
import { households, invitations, members, parentalConsents, profileGuardians } from './schema';
import { testDatabase } from './testing';

// The lookups that find households before one is set (ADR-0008 §9, clarifications), as the app's
// role, which row-level security binds (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

let next = 0;
const newId = () => `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`;
const newAccount = async () => {
  const [row] = await db
    .insert(accounts)
    .values({ name: 'Robin', email: `robin-${String(++next)}@example.org`, culture: 'en-BE' })
    .returning({ id: accounts.id });
  if (!row) throw new Error('No account');
  return row.id;
};
/** A household with a profile for each of `accountIds`, and one without an account. */
const newHousehold = async (...accountIds: string[]) => {
  const id = newId();
  await inHousehold(db, id, async (tx) => {
    await tx.insert(households).values({
      id,
      name: 'Ash Lane',
      country: 'BE',
      language: 'en',
      timeZone: 'Europe/Brussels',
      weekStartDay: 1,
    });
    await tx.insert(members).values([
      ...accountIds.map((accountId) => ({
        householdId: id,
        name: 'Robin',
        role: 'adult' as const,
        accountId,
      })),
      { householdId: id, name: 'Kim', role: 'adult' },
    ]);
  });
  return id;
};

describe('accountHouseholds (ADR-0008 §9, clarification)', () => {
  it('finds the households an account is a member of, and no others', async () => {
    const robin = await newAccount();
    const sam = await newAccount();
    const ash = await newHousehold(robin, sam);
    const birch = await newHousehold(robin);
    await newHousehold(sam);
    expect((await accountHouseholds(db, robin)).sort()).toEqual([ash, birch].sort());
    expect(await accountHouseholds(db, await newAccount())).toEqual([]);
  });

  it('works in any transaction, set to a household or not', async () => {
    const robin = await newAccount();
    const ash = await newHousehold(robin);
    expect(await db.transaction((tx) => accountHouseholds(tx, robin))).toEqual([ash]);
  });
});

describe('accountDataHouseholds (ADR-0012 §6, ADR-0008 §9, clarifications)', () => {
  it('finds those it is in or left, closed ones too, and those of children it answers for', async () => {
    const robin = await newAccount();
    const member = await newHousehold(robin);
    const closed = await newHousehold(robin);
    await inHousehold(db, closed, (tx) => tx.update(households).set({ closedAt: new Date() }));
    const left = await newHousehold(robin);
    await inHousehold(db, left, (tx) =>
      tx
        .update(members)
        .set({ accountId: null, formerAccountId: robin, leftAt: new Date() })
        .where(eq(members.accountId, robin)),
    );
    const guards = await newHousehold();
    const consented = await newHousehold();
    const child = async (householdId: string) => {
      const [kim] = await inHousehold(db, householdId, (tx) =>
        tx.select({ id: members.id }).from(members),
      );
      if (!kim) throw new Error('No profile');
      return { householdId, memberId: kim.id };
    };
    const guarded = await child(guards);
    await inHousehold(db, guards, (tx) =>
      tx.insert(profileGuardians).values({ ...guarded, accountId: robin }),
    );
    const agreed = await child(consented);
    await inHousehold(db, consented, (tx) =>
      tx.insert(parentalConsents).values({
        ...agreed,
        givenBy: robin,
        givenAt: new Date(),
        text: 'I agree.',
        language: 'en',
      }),
    );
    await newHousehold(await newAccount());
    expect((await accountDataHouseholds(db, robin)).sort()).toEqual(
      [member, closed, left, guards, consented].sort(),
    );
    // The link of a household it left makes it no member there (ADR-0018 §2, clarification).
    expect((await accountHouseholds(db, robin)).sort()).toEqual([member]);
    expect(await accountDataHouseholds(db, await newAccount())).toEqual([]);
  });
});

describe('invitationHousehold (ADR-0010 §5)', () => {
  /** An invitation to the profile without an account of a new household, by `tokenHash`. */
  const invited = async (tokenHash: string) => {
    const id = await newHousehold();
    await inHousehold(db, id, async (tx) => {
      const [kim] = await tx.select({ id: members.id }).from(members);
      if (!kim) throw new Error('No profile');
      await tx.insert(invitations).values({
        memberId: kim.id,
        householdId: id,
        tokenHash,
        expiresAt: new Date('2026-10-15T08:00:00Z'),
      });
    });
    return id;
  };

  it('finds the household of an invitation by its token’s hash, and nothing for any other', async () => {
    const ash = await invited('hash-of-ash');
    const birch = await invited('hash-of-birch');
    expect(await invitationHousehold(db, 'hash-of-ash')).toBe(ash);
    expect(await invitationHousehold(db, 'hash-of-birch')).toBe(birch);
    expect(await invitationHousehold(db, 'hash-of-nothing')).toBeNull();
    expect(await invitationHousehold(db, "' or 1=1 --")).toBeNull();
  });

  it('shows nothing else of the invitation without its household set', async () => {
    await invited('hash-of-cedar');
    expect(await db.select().from(invitations)).toEqual([]);
  });
});

describe('startedHouseholds (ADR-0007 §2, ADR-0008 §10)', () => {
  it('finds the households past setup, and none in setup', async () => {
    const inSetup = await newHousehold(await newAccount());
    const started = await newHousehold(await newAccount());
    await inHousehold(db, started, (tx) =>
      tx.update(households).set({ firstPlanWeek: '2026-10-12' }),
    );
    const found = await db.transaction((tx) => startedHouseholds(tx));
    expect(found).toContain(started);
    expect(found).not.toContain(inSetup);
  });

  it('leaves out a household while no adult in it has an account that isn’t suspended', async () => {
    const account = await newAccount();
    const paused = await newHousehold(account);
    const goesOn = await newHousehold(account, await newAccount());
    for (const id of [paused, goesOn]) {
      await inHousehold(db, id, (tx) => tx.update(households).set({ firstPlanWeek: '2026-10-12' }));
    }
    const suspendedAt = new Date('2026-10-08T08:00:00Z');
    await db
      .insert(suspensions)
      .values({ accountId: account, reason: 'taken-over', caseNumber: '1', suspendedAt });
    expect(await startedHouseholds(db)).toContain(goesOn);
    expect(await startedHouseholds(db)).not.toContain(paused);
    expect(await inHousehold(db, paused, (tx) => householdPaused(tx, paused))).toBe(true);
    await db
      .update(suspensions)
      .set({ endedAt: new Date('2026-10-09T08:00:00Z') })
      .where(eq(suspensions.accountId, account));
    expect(await startedHouseholds(db)).toContain(paused);
    expect(await inHousehold(db, paused, (tx) => householdPaused(tx, paused))).toBe(false);
  });

  it('leaves out one whose only adult has an account without an address of its own (ADR-0010 §7)', async () => {
    const account = await newAccount();
    const id = await newHousehold(account);
    await inHousehold(db, id, (tx) => tx.update(households).set({ firstPlanWeek: '2026-10-12' }));
    expect(await startedHouseholds(db)).toContain(id);
    await db
      .update(accounts)
      .set({ managed: true, email: `${account}@managed.invalid`, emailVerified: false })
      .where(eq(accounts.id, account));
    expect(await startedHouseholds(db)).not.toContain(id);
    expect(await inHousehold(db, id, (tx) => householdPaused(tx, id))).toBe(true);
  });
});

describe('closedHouseholds (ADR-0018 §2, ADR-0008 §9, clarifications)', () => {
  it('finds the closed households, in setup or past it, and no open one', async () => {
    const [inSetup, started] = [await newHousehold(), await newHousehold()];
    await newHousehold();
    const closedAt = new Date('2026-10-08T08:00:00Z');
    await inHousehold(db, inSetup, (tx) => tx.update(households).set({ closedAt }));
    await inHousehold(db, started, (tx) =>
      tx.update(households).set({ closedAt, firstPlanWeek: '2026-10-05' }),
    );
    // Beside those another test closed.
    const found = await closedHouseholds(db);
    expect(found).toEqual(expect.arrayContaining([inSetup, started]));
    const open = await inHousehold(db, inSetup, (tx) =>
      tx.update(households).set({ closedAt: null }).returning({ id: households.id }),
    );
    expect(open).toHaveLength(1);
    expect(await closedHouseholds(db)).toEqual(found.filter((id) => id !== inSetup));
  });
});

describe('deletedProfileHouseholds (ADR-0012 §5, ADR-0008 §9, clarifications)', () => {
  it('finds the households with a consent record of a deleted profile, once each, and no others', async () => {
    const robin = await newAccount();
    const agreed = { givenBy: robin, givenAt: new Date(), text: 'I agree.', language: 'en' };
    const [deleted, kept] = [await newHousehold(), await newHousehold()];
    await newHousehold();
    const gone = { householdId: deleted, childName: 'Kim', profileDeletedAt: new Date() };
    await inHousehold(db, deleted, (tx) =>
      tx.insert(parentalConsents).values([
        { ...agreed, ...gone },
        { ...agreed, ...gone },
      ]),
    );
    await inHousehold(db, kept, async (tx) => {
      const [kim] = await tx.select({ id: members.id }).from(members);
      if (!kim) throw new Error('No profile');
      await tx.insert(parentalConsents).values({ ...agreed, householdId: kept, memberId: kim.id });
    });
    expect(await deletedProfileHouseholds(db)).toEqual([deleted]);
  });
});

describe('childConsentHouseholds (ADR-0012 §5, ADR-0008 §9, clarifications)', () => {
  it('finds the households with a consent record for the child’s account, once each, and no others', async () => {
    const [robin, kim, other] = [await newAccount(), await newAccount(), await newAccount()];
    const agreed = { givenBy: robin, givenAt: new Date(), text: 'I agree.', language: 'en' };
    const consents = async (householdId: string, childAccountId: string | null) => {
      const gone = { householdId, childName: 'Kim', profileDeletedAt: new Date(), childAccountId };
      await inHousehold(db, householdId, (tx) =>
        tx.insert(parentalConsents).values([
          { ...agreed, ...gone },
          { ...agreed, ...gone },
        ]),
      );
      return householdId;
    };
    // The second household is gone, and only its records are left.
    const theirs = [await consents(await newHousehold(), kim), await consents(newId(), kim)];
    await consents(await newHousehold(), other);
    await consents(await newHousehold(), null);
    const found = await db.transaction((tx) => childConsentHouseholds(tx, kim));
    expect(found.sort()).toEqual(theirs.sort());
  });
});

describe('openHouseholds (ADR-0008 §9, §10, ADR-0014 §7)', () => {
  it('finds the households in setup and past it, and none closed', async () => {
    const inSetup = await newHousehold();
    const started = await newHousehold();
    const closed = await newHousehold();
    await inHousehold(db, started, (tx) =>
      tx.update(households).set({ firstPlanWeek: '2026-10-12' }),
    );
    await inHousehold(db, closed, (tx) => tx.update(households).set({ closedAt: new Date() }));
    const found = await db.transaction((tx) => openHouseholds(tx));
    expect(found).toEqual(expect.arrayContaining([inSetup, started]));
    expect(found).not.toContain(closed);
  });
});

describe('unopenedHouseholds (ADR-0012 §5, ADR-0008 §9, clarifications)', () => {
  it('finds those last opened on the day or before, but none closed or paused (ADR-0018 §8)', async () => {
    const robin = await newAccount();
    const suspended = await newAccount();
    await db.insert(suspensions).values({
      accountId: suspended,
      reason: 'taken-over',
      caseNumber: '1',
      suspendedAt: new Date(),
    });
    const lastOpened = async (lastOpenedOn: string, account: string, closedAt?: Date) => {
      const id = await newHousehold(account);
      await inHousehold(db, id, (tx) => tx.update(households).set({ lastOpenedOn, closedAt }));
      return id;
    };
    const [on, before] = [
      await lastOpened('2024-10-08', robin),
      await lastOpened('2024-01-01', robin),
    ];
    await lastOpened('2024-10-09', robin);
    await lastOpened('2024-10-08', robin, new Date());
    await lastOpened('2024-10-08', suspended);
    expect((await unopenedHouseholds(db, '2024-10-08')).sort()).toEqual([on, before].sort());
  });
});

describe('the lookup functions (ADR-0008 §9, clarification)', () => {
  it('are these, and no others, so a new one is reviewed', async () => {
    const { rows } = await db.execute<{ name: string }>(sql`
      select p.proname as name
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'auth') and p.prosecdef
      order by name`);
    expect(rows.map((row) => row.name)).toEqual([
      'account_data_households',
      'account_households',
      'child_consent_households',
      'closed_households',
      'deleted_profile_households',
      'invitation_household',
      'open_households',
      'started_households',
      'unopened_households',
    ]);
  });

  it('return household ids, and nothing else', async () => {
    const { rows } = await db.execute<{ name: string; result: string }>(sql`
      select p.proname as name, pg_get_function_result(p.oid) as result
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prosecdef`);
    expect(rows.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: 'account_data_households', result: 'SETOF uuid' },
      { name: 'account_households', result: 'SETOF uuid' },
      { name: 'child_consent_households', result: 'SETOF uuid' },
      { name: 'closed_households', result: 'SETOF uuid' },
      { name: 'deleted_profile_households', result: 'SETOF uuid' },
      { name: 'invitation_household', result: 'SETOF uuid' },
      { name: 'open_households', result: 'SETOF uuid' },
      { name: 'started_households', result: 'SETOF uuid' },
      { name: 'unopened_households', result: 'SETOF uuid' },
    ]);
  });

  it('run only for who was granted them, and find their tables in our schema alone', async () => {
    // Every one in the database that runs with its owner's rights, so a new one is covered by itself.
    const { rows } = await db.execute<{
      name: string;
      anyone: boolean;
      settings: string[] | null;
    }>(sql`
      select p.oid::regprocedure::text as name,
        has_function_privilege('public', p.oid, 'execute') as anyone,
        p.proconfig as settings
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where p.prosecdef and n.nspname not in ('pg_catalog', 'information_schema')`);
    expect(rows).not.toEqual([]);
    expect(rows).toEqual(
      rows.map(({ name }) => ({
        name,
        anyone: false,
        // Temporary tables last, or a caller's own would be read as ours.
        settings: ['search_path=public, pg_temp'],
      })),
    );
  });
});
