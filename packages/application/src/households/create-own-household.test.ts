import {
  accountHouseholds,
  accounts,
  inHousehold,
  members,
  passkeys,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recoveryWaitTime } from '../accounts/recovery-wait';
import { settableClock } from '../testing';
import { createOwnHousehold, ownHouseholdToCreate } from './create-own-household';

// Someone with an account and no household starts one (ADR-0018 §4, ADR-0007 §2, ADR-0010 §1, §3),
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

const input = {
  name: 'Birch Court',
  headName: 'Alex',
  country: 'BE',
  timeZone: 'Europe/Brussels',
  language: 'en',
  weekStartDay: 1,
  adult: true,
};

const households = (account: string) => accountHouseholds(db, account);

describe('starting a household with an account (ADR-0018 §4)', () => {
  it('makes the account its only head, once', async () => {
    const context = await alex();
    expect(await ownHouseholdToCreate(context)).toEqual({
      ok: true,
      name: 'Alex',
      asksTerms: false,
    });
    // Sent twice at the same moment.
    const results = await Promise.all([
      createOwnHousehold(context, input),
      createOwnHousehold(context, input),
    ]);
    expect(results).toContainEqual({ ok: false, error: 'in-household' });
    const [id, ...others] = await households(context.account);
    if (!id) throw new Error('No household');
    expect(others).toEqual([]);
    expect(results).toContainEqual({ ok: true, householdId: id });
    expect(
      await inHousehold(db, id, (tx) =>
        tx
          .select({ name: members.name, role: members.role, accountId: members.accountId })
          .from(members),
      ),
    ).toEqual([{ name: 'Alex', role: 'head', accountId: context.account }]);
    expect(await ownHouseholdToCreate(context)).toEqual({ ok: false, error: 'in-household' });
  });

  it('needs two factors, and waits after a recovery with a code (ADR-0010 §3, ADR-0030 §2)', async () => {
    const recoveredAt = new Date(now.epochMilliseconds);
    const waitsUntil = new Date(now.add(recoveryWaitTime).epochMilliseconds);
    for (const [context, error] of [
      [await alex({ passkey: false }), 'two-factors'],
      [await alex({ recoveredAt, waitsUntil }), 'recovery-wait'],
    ] as const) {
      expect(await ownHouseholdToCreate(context)).toEqual({ ok: false, error });
      expect(await createOwnHousehold(context, input)).toEqual({ ok: false, error });
      expect(await households(context.account)).toEqual([]);
    }
    const waited = await alex({ recoveredAt, waitsUntil });
    const later = { ...waited, clock: settableClock(now.add(recoveryWaitTime)) };
    expect(await createOwnHousehold(later, input)).toMatchObject({ ok: true });
  });

  it('needs a confirmed e-mail address (ADR-0010 §1)', async () => {
    const context = await alex({ emailVerified: false });
    const refused = { ok: false, error: 'not-allowed' };
    expect(await ownHouseholdToCreate(context)).toEqual(refused);
    expect(await createOwnHousehold(context, input)).toEqual(refused);
    expect(await households(context.account)).toEqual([]);
  });

  it('is for someone 18 or older, with every field valid (ADR-0010 §1)', async () => {
    const context = await alex({ terms: { version: '2' } });
    expect(await createOwnHousehold(context, { ...input, name: ' ', adult: false })).toEqual({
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
    expect(await createOwnHousehold(older, input)).toMatchObject({ fields: ['terms'] });
    expect(await createOwnHousehold(older, { ...input, terms: true })).toMatchObject({ ok: true });
    expect(await kept(older.account)).toEqual({
      version: '2',
      at: new Date(now.epochMilliseconds),
    });
    const same = await alex({ terms, termsVersion: '2', termsAcceptedAt: before });
    expect(await ownHouseholdToCreate(same)).toMatchObject({ asksTerms: false });
    expect(await createOwnHousehold(same, input)).toMatchObject({ ok: true });
    expect(await kept(same.account)).toEqual({ version: '2', at: before });
  });
});
