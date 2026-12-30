import { accounts, atVersion, nextVersion, ownAddress, type Database } from '@householdr/db';
import { cultureCountries } from '@householdr/domain';
import { eq } from 'drizzle-orm';
import * as v from 'valibot';
import { name } from '../households/name';
import type { Flags } from '../ports';
import type { AccountContext } from '../notifications/preferences';
import { canForOwnAccount } from './account';
import { offeredLanguages } from './language';

/** An account's own details, as its page shows them (ADR-0012 §6, ADR-0010 §1). */
export interface AccountDetails {
  name: string;
  /** None for a managed account, whose generated one is never shown (ADR-0010 §7, clarification). */
  email: string | null;
  /** The language they read the app in and the country whose conventions they see, such as `nl-BE`. */
  culture: string;
  /** The version a correction is made from (ADR-0019 §5). */
  version: number;
}

/** Whether the account signed in may correct these details: only its own (ADR-0012 §6). */
const mayCorrect = ({ db, account }: AccountContext) =>
  canForOwnAccount(db, account, 'account.details');

async function detailsOf(db: Database, account: string): Promise<AccountDetails> {
  const [row] = await db
    .select({
      name: accounts.name,
      email: ownAddress,
      culture: accounts.culture,
      version: accounts.version,
    })
    .from(accounts)
    .where(eq(accounts.id, account));
  if (!row) throw new Error('A session without an account.');
  return row;
}

type AccountDetailsResult =
  { ok: true; details: AccountDetails } | { ok: false; error: 'not-allowed' };

/** The account's own name, e-mail address and culture, for its page (ADR-0012 §6). */
export async function accountDetailsOf(context: AccountContext): Promise<AccountDetailsResult> {
  if (!(await mayCorrect(context))) return { ok: false, error: 'not-allowed' };
  return { ok: true, details: await detailsOf(context.db, context.account) };
}

/** The version a form was loaded with (CODE-12). */
const version = v.pipe(v.number(), v.integer(), v.minValue(1));

/** What correcting the name sends (CODE-12). */
const correction = v.object({ name, version });

/** What choosing a culture sends (CODE-12): an offered language and any country (ADR-0016 §1). */
const choice = (flags: Flags) =>
  v.object({
    language: v.picklist(offeredLanguages(flags)),
    country: v.picklist(cultureCountries),
    version,
  });

type ChangeAccountResult =
  | { ok: true }
  | { ok: false; error: 'not-allowed' }
  /** No name or one over 100 characters, or no such language or country. */
  | { ok: false; error: 'invalid' }
  /** Changed from another device since the form was loaded, so nothing was (ADR-0019 §5). */
  | { ok: false; error: 'conflict'; current: AccountDetails };

/**
 * Corrects the account's own name from the version its form was loaded with (ADR-0012 §6,
 * ADR-0019 §5). It is the account's name, shown on the person's own pages and to the heads who see
 * who accepted an invitation; each household shows them by their profile's name there, which this
 * doesn't change (ADR-0010 §1, clarification).
 */
export async function changeAccountName(
  context: AccountContext,
  input: unknown,
): Promise<ChangeAccountResult> {
  if (!(await mayCorrect(context))) return { ok: false, error: 'not-allowed' };
  const parsed = v.safeParse(correction, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { version, ...change } = parsed.output;
  return changeFrom(context, version, change);
}

/**
 * Chooses the account's own language and country (ADR-0016 §2), from the version their form was
 * loaded with (ADR-0019 §5). Nobody else sees them, and other members keep theirs.
 */
export async function changeCulture(
  context: AccountContext,
  input: unknown,
  flags: Flags,
): Promise<ChangeAccountResult> {
  if (!(await mayCorrect(context))) return { ok: false, error: 'not-allowed' };
  const parsed = v.safeParse(choice(flags), input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { language, country, version } = parsed.output;
  return changeFrom(context, version, { culture: `${language}-${country}` });
}

async function changeFrom(
  context: AccountContext,
  version: number,
  change: { name: string } | { culture: string },
): Promise<ChangeAccountResult> {
  const table = { id: accounts.id, version: accounts.version };
  const changed = await context.db
    .update(accounts)
    .set({ ...change, version: nextVersion(table) })
    .where(atVersion(table, context.account, version))
    .returning({ id: accounts.id });
  if (changed.length === 0) {
    return { ok: false, error: 'conflict', current: await detailsOf(context.db, context.account) };
  }
  return { ok: true };
}
