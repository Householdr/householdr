import {
  accounts,
  connect,
  credentials,
  households,
  inHousehold,
  members,
  passkeys,
  profileGuardians,
  type Database,
  type Transaction,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { managedTestAccount, settableClock } from '../testing';
import { createHousehold } from './create-household';
import {
  accountHouseholdList,
  mayRemoveAccountPasskey,
  mayTurnOffTwoFactor,
  membership,
  viewHousehold,
} from './membership';

// Who is a member of which household, and what they see of it (ADR-0017 §2, ADR-0007 §1), on a
// real database (TEST-11).

let db: Database;
let url: string;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, url, close } = await testDatabase());
});
afterAll(() => close());

let next = 0;
const newAccount = async () => {
  const [row] = await db
    .insert(accounts)
    .values({ name: 'Robin', email: `robin-${String(++next)}@example.org`, culture: 'en-BE' })
    .returning({ id: accounts.id });
  if (!row) throw new Error('No account');
  return row.id;
};
const signedIn = (account: string) => ({ account, twoFactor: true });
const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));

/** A household created by `founder`, as its head. */
const household = async (founder: string, name = 'Ash Lane') => {
  const result = await createHousehold(
    { db, actor: signedIn(founder), account: { id: founder, managed: false, guardians: [] } },
    {
      name,
      headName: 'Robin',
      country: 'BE',
      timeZone: 'Europe/Brussels',
      language: 'en',
      weekStartDay: 1,
      adult: true,
    },
  );
  if (!result.ok) throw new Error(`Not created: ${result.error}`);
  return result.householdId;
};

/** Adds profiles to household `id`, linked to `accountId` when given. */
const addMembers = (
  id: string,
  ...profiles: { name: string; role: 'adult' | 'child'; accountId?: string }[]
) =>
  inHousehold(db, id, (tx) =>
    tx.insert(members).values(
      profiles.map((profile) => ({
        householdId: id,
        ...profile,
        birthDate: profile.role === 'child' ? '2016-03-01' : null,
      })),
    ),
  );

/** Gives `account` a passkey that no device holds, and returns its ID. */
const addPasskey = async (account: string) => {
  const [row] = await db
    .insert(passkeys)
    .values({
      userId: account,
      publicKey: 'a-key',
      credentialID: `credential-${String(++next)}`,
      counter: 0,
      deviceType: 'singleDevice',
      backedUp: false,
    })
    .returning({ id: passkeys.id });
  if (!row) throw new Error('No passkey');
  return row.id;
};
/** Gives `account` a password, as the library keeps one: by its hash. */
const addPassword = (account: string) =>
  db.insert(credentials).values({
    userId: account,
    accountId: account,
    providerId: 'credential',
    password: 'a-slow-hash',
  });
/** Turns codes from an authenticator app on or off for `account` (ADR-0010 §2). */
const setTotp = (account: string, on: boolean) =>
  db.update(accounts).set({ twoFactorEnabled: on }).where(eq(accounts.id, account));

describe('membership (ADR-0017 §2)', () => {
  it('is the account’s member in the household, with two factors once it has a passkey', async () => {
    const robin = await newAccount();
    const id = await household(robin);
    const head = await membership({ db, clock }, robin, id);
    expect(head).toMatchObject({ role: 'head', hasAccount: true, twoFactor: false });
    await addPasskey(robin);
    expect(await membership({ db, clock }, robin, id)).toMatchObject({ twoFactor: true });
  });

  it('has two factors with a password once TOTP is on, and not before (ADR-0010 §3)', async () => {
    const robin = await newAccount();
    const id = await household(robin);
    await addPassword(robin);
    expect(await membership({ db, clock }, robin, id)).toMatchObject({
      role: 'head',
      twoFactor: false,
    });
    await setTotp(robin, true);
    expect(await membership({ db, clock }, robin, id)).toMatchObject({
      role: 'head',
      twoFactor: true,
    });
    await setTotp(robin, false);
    expect(await membership({ db, clock }, robin, id)).toMatchObject({ twoFactor: false });
  });

  it('has two factors with a password beside a passkey only once TOTP is on (ADR-0037 §1)', async () => {
    const robin = await newAccount();
    const id = await household(robin);
    await addPasskey(robin);
    expect(await membership({ db, clock }, robin, id)).toMatchObject({ twoFactor: true });
    await addPassword(robin);
    expect(await membership({ db, clock }, robin, id)).toMatchObject({
      role: 'head',
      twoFactor: false,
    });
    await setTotp(robin, true);
    expect(await membership({ db, clock }, robin, id)).toMatchObject({ twoFactor: true });
  });

  it('has no two factors from TOTP without a password', async () => {
    const robin = await newAccount();
    const id = await household(robin);
    await setTotp(robin, true);
    expect(await membership({ db, clock }, robin, id)).toMatchObject({ twoFactor: false });
  });

  it('is nothing for an account outside the household, or an id that isn’t one', async () => {
    const id = await household(await newAccount());
    expect(await membership({ db, clock }, await newAccount(), id)).toBeNull();
    expect(await membership({ db, clock }, await newAccount(), crypto.randomUUID())).toBeNull();
    expect(await membership({ db, clock }, await newAccount(), "x' or 1=1 --")).toBeNull();
  });
});

// Each check reads the sign-in methods in the transaction that makes the change (ADR-0010 §3).
const turnOff = (account: string) => db.transaction((tx) => mayTurnOffTwoFactor(account, tx));
const removing = (account: string, passkey: string) =>
  db.transaction((tx) => mayRemoveAccountPasskey(account, passkey, tx));

describe('mayTurnOffTwoFactor (ADR-0010 §3)', () => {
  /** An account with a password and TOTP on, as anyone who can turn TOTP off has. */
  const withTotp = async () => {
    const account = await newAccount();
    await addPassword(account);
    await setTotp(account, true);
    return account;
  };

  it('refuses a head without a passkey, whose password would be left on its own', async () => {
    const robin = await withTotp();
    await household(robin);
    expect(await turnOff(robin)).toBe(false);
    await addPasskey(robin);
    expect(await turnOff(robin)).toBe(true);
  });

  it('refuses a head of any of the account’s households', async () => {
    const robin = await withTotp();
    const sam = await newAccount();
    await addMembers(await household(sam), { name: 'Robin', role: 'adult', accountId: robin });
    expect(await turnOff(robin)).toBe(true);
    await household(robin, 'Birch Court');
    expect(await turnOff(robin)).toBe(false);
  });

  it('refuses a guardian of a child’s account or profile, in no household that closed', async () => {
    const ofAccount = await withTotp();
    await managedTestAccount(db, { guardians: [ofAccount] });
    expect(await turnOff(ofAccount)).toBe(false);
    const ofProfile = await withTotp();
    const id = await household(await newAccount());
    await inHousehold(db, id, async (tx) => {
      const [kim] = await tx
        .insert(members)
        .values({ householdId: id, name: 'Kim', role: 'child', birthDate: '2016-03-01' })
        .returning({ id: members.id });
      if (!kim) throw new Error('No Kim');
      const guarded = { householdId: id, memberId: kim.id, accountId: ofProfile };
      await tx.insert(profileGuardians).values(guarded);
    });
    // Not a member there, as a guardian needn't be (§9).
    expect(await turnOff(ofProfile)).toBe(false);
    expect(await removing(ofProfile, await addPasskey(ofProfile))).toBe(true);
    await db.delete(passkeys).where(eq(passkeys.userId, ofProfile));
    await inHousehold(db, id, (tx) => tx.update(households).set({ closedAt: new Date() }));
    expect(await turnOff(ofProfile)).toBe(true);
  });

  it('lets an account that heads no household turn it off', async () => {
    expect(await turnOff(await withTotp())).toBe(true);
  });
});

describe('mayRemoveAccountPasskey (ADR-0010 §3, clarification)', () => {
  it('refuses a head’s last passkey without a password with TOTP', async () => {
    const robin = await newAccount();
    await household(robin);
    const passkey = await addPasskey(robin);
    expect(await removing(robin, passkey)).toBe(false);
    await addPassword(robin);
    expect(await removing(robin, passkey)).toBe(false);
    await setTotp(robin, true);
    expect(await removing(robin, passkey)).toBe(true);
  });

  it('lets a head remove a passkey while another one is left', async () => {
    const robin = await newAccount();
    await household(robin);
    const first = await addPasskey(robin);
    const second = await addPasskey(robin);
    expect(await removing(robin, first)).toBe(true);
    expect(await removing(robin, second)).toBe(true);
    await db.delete(passkeys).where(eq(passkeys.id, first));
    expect(await removing(robin, second)).toBe(false);
  });

  it('refuses a head of any of the account’s households', async () => {
    const robin = await newAccount();
    const passkey = await addPasskey(robin);
    const sam = await newAccount();
    await addMembers(await household(sam), { name: 'Robin', role: 'adult', accountId: robin });
    expect(await removing(robin, passkey)).toBe(true);
    await household(robin, 'Birch Court');
    expect(await removing(robin, passkey)).toBe(false);
  });

  it('lets an account that heads no household remove its last passkey', async () => {
    const robin = await newAccount();
    expect(await removing(robin, await addPasskey(robin))).toBe(true);
  });
});

describe('accountHouseholdList (ADR-0008 §9, clarification)', () => {
  it('lists the account’s households by name, with its role in each, and no others', async () => {
    const robin = await newAccount();
    const sam = await newAccount();
    const birch = await household(robin, 'Birch Court');
    const ash = await household(sam, 'Ash Lane');
    await addMembers(ash, { name: 'Robin', role: 'adult', accountId: robin });
    await household(sam, 'Cedar Row');
    expect(await accountHouseholdList({ db }, robin)).toEqual([
      { id: ash, name: 'Ash Lane', role: 'adult', settingUp: false },
      { id: birch, name: 'Birch Court', role: 'head', settingUp: true },
    ]);
    expect(await accountHouseholdList({ db }, await newAccount())).toEqual([]);
  });
});

describe('viewHousehold (ADR-0007 §1, ADR-0018 §3)', () => {
  it('shows the household’s name and members, heads first, then adults and children', async () => {
    const robin = await newAccount();
    const id = await household(robin);
    await addMembers(id, { name: 'Sam', role: 'child' }, { name: 'Alex', role: 'adult' });
    const member = await membership({ db, clock }, robin, id);
    if (!member) throw new Error('Not a member');
    const view = await viewHousehold({ db, clock, householdId: id, member });
    expect(view).toMatchObject({
      ok: true,
      name: 'Ash Lane',
      members: [
        { id: member.id, name: 'Robin', role: 'head' },
        { name: 'Alex', role: 'adult' },
        { name: 'Sam', role: 'child' },
      ],
    });
  });

  it('shows nothing to a profile without an account, which can’t act (ADR-0018 §4)', async () => {
    const id = await household(await newAccount());
    const profile = {
      id: crypto.randomUUID(),
      role: 'adult' as const,
      hasAccount: false,
      twoFactor: false,
    };
    expect(await viewHousehold({ db, clock, householdId: id, member: profile })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
  });
});

describe('the checks before a second factor is taken away', () => {
  it('need no connection but their transaction’s', async () => {
    const robin = await newAccount();
    await household(robin);
    await household(robin, 'Birch Court');
    const passkey = await addPasskey(robin);
    // A pool of their own, all of it in use by the transactions. One that needs another connection
    // is refused it after a second, instead of waiting for ever.
    const own = await connect(url, (error) => {
      throw error;
    });
    Object.assign(own.db.$client.options, { max: 2, connectionTimeoutMillis: 1000 });
    try {
      let begun = 0;
      let go = () => {};
      const all = new Promise<void>((resolve) => (go = resolve));
      const together = <T>(check: (tx: Transaction) => Promise<T>) =>
        own.db.transaction(async (tx) => {
          if (++begun === 2) go();
          await all;
          return check(tx);
        });
      expect(
        await Promise.all([
          together((tx) => mayTurnOffTwoFactor(robin, tx)),
          together((tx) => mayRemoveAccountPasskey(robin, passkey, tx)),
        ]),
      ).toEqual([true, false]);
    } finally {
      await own.close();
    }
  });
});
