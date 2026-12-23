import { accounts, inHousehold, members, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHousehold } from '../households/create-household';
import { openWhatsNew, whatsNewFor } from './whats-new';

// What's new in the app, for adults only, with the newest entry each account has seen (ADR-0032), on
// a real database (TEST-11). Invented accounts (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

let next = 0;
/** An account of its own for each test, in no household, as its context. */
const signedIn = async () => {
  const email = `robin-${String(++next)}@example.org`;
  const [row] = await db
    .insert(accounts)
    .values({ name: 'Robin', email, culture: 'en-BE' })
    .returning({ id: accounts.id });
  if (!row) throw new Error('No account');
  return { db, account: row.id };
};

/** The head of a household of its own, and that household. */
const head = async () => {
  const context = await signedIn();
  const { account } = context;
  const created = await createHousehold(
    {
      db,
      actor: { account, twoFactor: true },
      account: { id: account, managed: false, guardians: [] },
    },
    {
      name: 'Ash Lane',
      headName: 'Robin',
      country: 'BE',
      timeZone: 'Europe/Brussels',
      language: 'en',
      weekStartDay: 1,
      adult: true,
    },
  );
  if (!created.ok) throw new Error(`Not created: ${created.error}`);
  return { context, householdId: created.householdId };
};

/** Another member of a household, with an account. */
const memberAs = async (role: 'adult' | 'child') => {
  const { householdId } = await head();
  const context = await signedIn();
  await inHousehold(db, householdId, (tx) =>
    tx.insert(members).values({
      ...{ householdId, name: 'Kim', role, accountId: context.account },
      birthDate: role === 'child' ? '2012-03-01' : null,
    }),
  );
  return context;
};

const seenBy = async (account: string) => {
  const [row] = await db
    .select({ seen: accounts.whatsNewSeen })
    .from(accounts)
    .where(eq(accounts.id, account));
  return row?.seen;
};

describe('What’s new (ADR-0032)', () => {
  it('is unread for a head and for an adult until they open it, each for themselves', async () => {
    const { context: robin } = await head();
    const kim = await memberAs('adult');
    expect(await whatsNewFor(robin, 2)).toBe('unread');
    expect(await whatsNewFor(kim, 2)).toBe('unread');
    expect(await openWhatsNew(robin, 2)).toEqual({ ok: true });
    expect(await whatsNewFor(robin, 2)).toBe('read');
    expect(await whatsNewFor(kim, 2)).toBe('unread');
  });

  it('is unread again with a newer entry', async () => {
    const { context } = await head();
    await openWhatsNew(context, 2);
    expect(await whatsNewFor(context, 3)).toBe('unread');
  });

  it('never goes back to an older entry', async () => {
    const { context } = await head();
    await openWhatsNew(context, 3);
    expect(await openWhatsNew(context, 2)).toEqual({ ok: true });
    expect(await seenBy(context.account)).toBe(3);
  });

  it('isn’t there for a child, and keeps nothing', async () => {
    const mia = await memberAs('child');
    expect(await whatsNewFor(mia, 2)).toBeNull();
    expect(await openWhatsNew(mia, 2)).toEqual({ ok: false, error: 'not-found' });
    expect(await seenBy(mia.account)).toBe(0);
  });

  it('isn’t there for an account in no household, which may be a child’s', async () => {
    const context = await signedIn();
    expect(await whatsNewFor(context, 2)).toBeNull();
    expect(await openWhatsNew(context, 2)).toEqual({ ok: false, error: 'not-found' });
  });

  it('isn’t there without entries', async () => {
    const { context } = await head();
    expect(await whatsNewFor(context, 0)).toBeNull();
    expect(await openWhatsNew(context, 0)).toEqual({ ok: false, error: 'not-found' });
  });
});
