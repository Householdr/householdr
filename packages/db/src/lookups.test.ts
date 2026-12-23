import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accounts } from './auth-schema';
import { inHousehold, type Database } from './connection';
import {
  accountHouseholds,
  invitationHousehold,
  openHouseholds,
  startedHouseholds,
} from './lookups';
import { households, invitations, members } from './schema';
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
    const inSetup = await newHousehold();
    const started = await newHousehold();
    await inHousehold(db, started, (tx) =>
      tx.update(households).set({ firstPlanWeek: '2026-10-12' }),
    );
    const found = await db.transaction((tx) => startedHouseholds(tx));
    expect(found).toContain(started);
    expect(found).not.toContain(inSetup);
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

describe('the lookup functions (ADR-0008 §9, clarification)', () => {
  it('are these, and no others, so a new one is reviewed', async () => {
    const { rows } = await db.execute<{ name: string }>(sql`
      select p.proname as name
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'auth') and p.prosecdef
      order by name`);
    expect(rows.map((row) => row.name)).toEqual([
      'account_households',
      'invitation_household',
      'open_households',
      'started_households',
    ]);
  });

  it('return household ids, and nothing else', async () => {
    const { rows } = await db.execute<{ name: string; result: string }>(sql`
      select p.proname as name, pg_get_function_result(p.oid) as result
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prosecdef`);
    expect(rows.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: 'account_households', result: 'SETOF uuid' },
      { name: 'invitation_household', result: 'SETOF uuid' },
      { name: 'open_households', result: 'SETOF uuid' },
      { name: 'started_households', result: 'SETOF uuid' },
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
