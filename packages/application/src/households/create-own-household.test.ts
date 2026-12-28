import {
  accountHouseholds,
  accounts,
  credentials,
  inHousehold,
  members,
  passkeys,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recoveryWaitTime } from '../accounts/recovery-wait';
import { managedTestAccount, settableClock } from '../testing';
import { createOwnHousehold, ownHouseholdToCreate } from './create-own-household';

// Someone with an account starts a household (ADR-0005 §1, ADR-0018 §4, ADR-0007 §2, ADR-0010 §1, §3),
// on a real database (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const now = Temporal.Instant.from('2026-10-08T08:00:00Z');
const clock = settableClock(now);
let next = 0;

/** A new account without a household, with a passkey unless said otherwise. */
const alex = async ({
  passkey = true,
  terms = null,
  ...values
}: {
  passkey?: boolean;
  terms?: { version: string } | null;
} & Partial<typeof accounts.$inferInsert> = {}) => {
  const n = String(++next);
  const [row] = await db
    .insert(accounts)
    .values({
      name: 'Alex',
      email: `alex-${n}@example.org`,
      culture: 'en-BE',
      emailVerified: true,
      ...values,
    })
    .returning({ id: accounts.id });
  if (!row) throw new Error('No account');
  if (passkey) {
    await db.insert(passkeys).values({
      userId: row.id,
      publicKey: 'a-key',
      credentialID: `own-household-${n}`,
      counter: 0,
      deviceType: 'singleDevice',
      backedUp: false,
    });
  }
  return { db, clock, account: row.id, terms };
};

/** `context`'s account with a password too, as the library keeps one: by its hash. */
const withPassword = async (context: Awaited<ReturnType<typeof alex>>) => {
  const { account } = context;
  await db
    .insert(credentials)
    .values({ userId: account, accountId: account, providerId: 'credential', password: 'a-hash' });
  return context;
};

const input = {
  name: 'Birch Court',
  headName: 'Alex',
  country: 'BE',
  timeZone: 'Europe/Brussels',
  language: 'en',
  weekStartDay: 1,
  adult: true,
};

/** Sends a form of its own, unless `key` says which. */
const create = (
  context: Parameters<typeof createOwnHousehold>[0],
  fields: unknown,
  key: string = crypto.randomUUID(),
) => createOwnHousehold(context, key, fields);

const households = (account: string) => accountHouseholds(db, account);

describe('starting a household with an account (ADR-0018 §4)', () => {
  it('makes the account its only head, once', async () => {
    const context = await alex();
    expect(await ownHouseholdToCreate(context)).toEqual({
      ok: true,
      name: 'Alex',
      asksTerms: false,
    });
    // The same form, sent twice at the same moment, and once more later (ADR-0019 §6).
    const key = crypto.randomUUID();
    const results = await Promise.all([create(context, input, key), create(context, input, key)]);
    results.push(await create(context, input, key));
    const [id, ...others] = await households(context.account);
    if (!id) throw new Error('No household');
    expect(others).toEqual([]);
    expect(results).toEqual(results.map(() => ({ ok: true, householdId: id })));
    expect(
      await inHousehold(db, id, (tx) =>
        tx
          .select({ name: members.name, role: members.role, accountId: members.accountId })
          .from(members),
      ),
    ).toEqual([{ name: 'Alex', role: 'head', accountId: context.account }]);
  });

  it('starts another next to those the account is in, whatever its role there (ADR-0005 §1)', async () => {
    const context = await alex();
    const parents = await create(await alex(), { ...input, headName: 'Robin' });
    if (!parents.ok) throw new Error('No household');
    await inHousehold(db, parents.householdId, (tx) =>
      tx.insert(members).values({
        householdId: parents.householdId,
        name: 'Alex',
        role: 'adult',
        accountId: context.account,
        hadAccount: true,
      }),
    );
    expect(await ownHouseholdToCreate(context)).toMatchObject({ ok: true });
    // Two forms are two households, also at the same moment.
    const made = await Promise.all([create(context, input), create(context, input)]);
    const ids = made.map((result) => (result.ok ? result.householdId : result.error));
    expect((await households(context.account)).sort()).toEqual(
      [parents.householdId, ...ids].sort(),
    );
    expect(new Set(ids).size).toBe(2);
  });

  it('keeps one account’s form apart from another’s, and needs its key', async () => {
    const [one, other] = [await alex(), await alex()];
    const key = crypto.randomUUID();
    const made = [await create(one, input, key), await create(other, input, key)];
    const ids = made.map((result) => (result.ok ? result.householdId : result.error));
    expect(await households(one.account)).toEqual([ids[0]]);
    expect(await households(other.account)).toEqual([ids[1]]);
    expect(await create(one, input, 'no-key')).toEqual({ ok: false, error: 'not-allowed' });
    expect(await households(one.account)).toHaveLength(1);
  });

  it('needs two factors, and waits after a recovery with a code (ADR-0010 §3, ADR-0030 §2)', async () => {
    const recoveredAt = new Date(now.epochMilliseconds);
    const waitsUntil = new Date(now.add(recoveryWaitTime).epochMilliseconds);
    for (const [context, error] of [
      [await alex({ passkey: false }), 'two-factors'],
      // A password beside a passkey asks for a code from the app too (ADR-0037 §1).
      [await withPassword(await alex()), 'two-factors'],
      [await alex({ recoveredAt, waitsUntil }), 'recovery-wait'],
    ] as const) {
      expect(await ownHouseholdToCreate(context)).toEqual({ ok: false, error });
      expect(await create(context, input)).toEqual({ ok: false, error });
      expect(await households(context.account)).toEqual([]);
    }
    const waited = await alex({ recoveredAt, waitsUntil });
    const later = { ...waited, clock: settableClock(now.add(recoveryWaitTime)) };
    expect(await create(later, input)).toMatchObject({ ok: true });
    const both = await withPassword(await alex({ twoFactorEnabled: true }));
    expect(await create(both, input)).toMatchObject({ ok: true });
  });

  it('is for adults, also once a child took their account over (ADR-0010 §1, §7)', async () => {
    const teenager = await alex({ birthDate: '2010-03-01' });
    const child = { ...teenager, account: await managedTestAccount(db) };
    for (const context of [teenager, child]) {
      const refused = { ok: false, error: 'not-allowed' };
      expect(await ownHouseholdToCreate(context)).toEqual(refused);
      expect(await create(context, input)).toEqual(refused);
      expect(await households(context.account)).toEqual([]);
    }
  });

  it('needs a confirmed e-mail address (ADR-0010 §1)', async () => {
    const context = await alex({ emailVerified: false });
    const refused = { ok: false, error: 'not-allowed' };
    expect(await ownHouseholdToCreate(context)).toEqual(refused);
    expect(await create(context, input)).toEqual(refused);
    expect(await households(context.account)).toEqual([]);
  });

  it('is for someone 18 or older, with every field valid (ADR-0010 §1)', async () => {
    const context = await alex({ terms: { version: '2' } });
    expect(await create(context, { ...input, name: ' ', adult: false })).toEqual({
      ok: false,
      error: 'invalid',
      fields: ['name', 'adult', 'terms'],
    });
    expect(await households(context.account)).toEqual([]);
  });

  it('asks for the instance’s terms unless this version was accepted, and keeps when (ADR-0007 §2)', async () => {
    const terms = { version: '2' };
    const kept = async (account: string) => {
      const [row] = await db
        .select({ version: accounts.termsVersion, at: accounts.termsAcceptedAt })
        .from(accounts)
        .where(eq(accounts.id, account));
      return row;
    };
    const before = new Date('2026-01-01T00:00:00Z');
    const older = await alex({ terms, termsVersion: '1', termsAcceptedAt: before });
    expect(await ownHouseholdToCreate(older)).toMatchObject({ asksTerms: true });
    expect(await create(older, input)).toMatchObject({ fields: ['terms'] });
    expect(await create(older, { ...input, terms: true })).toMatchObject({ ok: true });
    expect(await kept(older.account)).toEqual({
      version: '2',
      at: new Date(now.epochMilliseconds),
    });
    const same = await alex({ terms, termsVersion: '2', termsAcceptedAt: before });
    expect(await ownHouseholdToCreate(same)).toMatchObject({ asksTerms: false });
    expect(await create(same, input)).toMatchObject({ ok: true });
    expect(await kept(same.account)).toEqual({ version: '2', at: before });
  });
});
