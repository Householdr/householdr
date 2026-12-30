import { accounts, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { settableFlags } from '../testing';
import { accountDetailsOf, changeAccountName, changeCulture } from './details';

// The account's own details, which only its holder corrects (ADR-0012 §6, ADR-0010 §1), on a real
// database (TEST-11). Invented accounts (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

let next = 0;
/** An account of its own for each test, as its context. */
const signedIn = async () => {
  const email = `robin-${String(++next)}@example.org`;
  const [row] = await db
    .insert(accounts)
    .values({ name: 'Robin', email, culture: 'en-BE' })
    .returning({ id: accounts.id });
  if (!row) throw new Error('No account');
  return { context: { db, account: row.id }, email };
};

describe('accountDetailsOf (ADR-0012 §6)', () => {
  it('gives the account its own name and e-mail address, and the version to correct them from', async () => {
    const { context, email } = await signedIn();
    expect(await accountDetailsOf(context)).toEqual({
      ok: true,
      details: { name: 'Robin', email, culture: 'en-BE', version: 1 },
    });
  });
});

describe('changeAccountName (ADR-0012 §6, ADR-0019 §5)', () => {
  it('corrects the name, trimmed, from the version the form was loaded with', async () => {
    const { context, email } = await signedIn();
    expect(await changeAccountName(context, { name: '  Robin Peeters ', version: 1 })).toEqual({
      ok: true,
    });
    expect(await accountDetailsOf(context)).toEqual({
      ok: true,
      details: { name: 'Robin Peeters', email, culture: 'en-BE', version: 2 },
    });
  });

  it('changes only its own account', async () => {
    const [robin, sam] = [await signedIn(), await signedIn()];
    await changeAccountName(robin.context, { name: 'Rob', version: 1 });
    expect(await accountDetailsOf(sam.context)).toMatchObject({
      details: { name: 'Robin', version: 1 },
    });
  });

  it('keeps nothing from a form loaded before another change, and gives the name now', async () => {
    const { context, email } = await signedIn();
    await changeAccountName(context, { name: 'Rob', version: 1 });
    expect(await changeAccountName(context, { name: 'Robbie', version: 1 })).toEqual({
      ok: false,
      error: 'conflict',
      current: { name: 'Rob', email, culture: 'en-BE', version: 2 },
    });
  });

  it.each([
    ['an empty name', { name: '   ', version: 1 }],
    ['a name over 100 characters', { name: 'R'.repeat(101), version: 1 }],
    ['no name', { version: 1 }],
    ['no version', { name: 'Rob' }],
    ['a version that is no number', { name: 'Rob', version: Number('x') }],
  ])('refuses %s, changing nothing', async (_, input) => {
    const { context } = await signedIn();
    expect(await changeAccountName(context, input)).toEqual({ ok: false, error: 'invalid' });
    const [row] = await db
      .select({ name: accounts.name, version: accounts.version })
      .from(accounts)
      .where(eq(accounts.id, context.account));
    expect(row).toEqual({ name: 'Robin', version: 1 });
  });

  it('keeps the name as plain text (ADR-0017 §3)', async () => {
    const { context } = await signedIn();
    await changeAccountName(context, { name: '<b>Robin</b>', version: 1 });
    expect(await accountDetailsOf(context)).toMatchObject({ details: { name: '<b>Robin</b>' } });
  });
});

describe('changeCulture (ADR-0016 §2, ADR-0019 §5)', () => {
  const dutch = settableFlags({ 'choose-language': true });

  it('chooses a language and a country, also one no household can be in', async () => {
    const { context, email } = await signedIn();
    const choice = { language: 'nl', country: 'CH', version: 1 };
    expect(await changeCulture(context, choice, dutch)).toEqual({ ok: true });
    expect(await accountDetailsOf(context)).toEqual({
      ok: true,
      details: { name: 'Robin', email, culture: 'nl-CH', version: 2 },
    });
  });

  it('chooses French only while its flag is on (CODE-20)', async () => {
    const { context } = await signedIn();
    const choice = { language: 'fr', country: 'BE', version: 1 };
    expect(await changeCulture(context, choice, dutch)).toEqual({ ok: false, error: 'invalid' });
    const french = settableFlags({ 'choose-language': true, french: true });
    expect(await changeCulture(context, choice, french)).toEqual({ ok: true });
    expect(await accountDetailsOf(context)).toMatchObject({ details: { culture: 'fr-BE' } });
  });

  it('changes only its own account', async () => {
    const [robin, sam] = [await signedIn(), await signedIn()];
    await changeCulture(robin.context, { language: 'nl', country: 'BE', version: 1 }, dutch);
    expect(await accountDetailsOf(sam.context)).toMatchObject({
      details: { culture: 'en-BE', version: 1 },
    });
  });

  it('keeps nothing from a form loaded before another change, and gives the choice now', async () => {
    const { context } = await signedIn();
    await changeCulture(context, { language: 'nl', country: 'NL', version: 1 }, dutch);
    const late = await changeCulture(context, { language: 'en', country: 'BE', version: 1 }, dutch);
    expect(late).toMatchObject({ error: 'conflict', current: { culture: 'nl-NL', version: 2 } });
  });

  it.each([
    ['a language the app doesn’t have', { language: 'fr', country: 'BE', version: 1 }],
    ['no such country', { language: 'nl', country: 'XX', version: 1 }],
    ['no language', { country: 'BE', version: 1 }],
    ['no version', { language: 'nl', country: 'BE' }],
  ])('refuses %s, changing nothing', async (_, input) => {
    const { context } = await signedIn();
    expect(await changeCulture(context, input, dutch)).toEqual({ ok: false, error: 'invalid' });
    expect(await accountDetailsOf(context)).toMatchObject({ details: { culture: 'en-BE' } });
  });
});
