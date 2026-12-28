import { createHash } from 'node:crypto';
import { accountHouseholds, accounts, type Database, type Transaction } from '@householdr/db';
import { hasTwoFactors } from '@householdr/domain';
import { eq } from 'drizzle-orm';
import * as v from 'valibot';
import { accountOf } from '../accounts/account';
import { recoveryWait, type RecoveryWaits } from '../accounts/recovery-wait';
import type { Clock, Flags } from '../ports';
import {
  createHousehold,
  invalidHouseholdFields,
  type NewHouseholdField,
} from './create-household';
import { signInMethods } from './sign-in-methods';

// Someone with an account starts a household: a first one, one after leaving another (ADR-0018 §4),
// or one next to those they are in (ADR-0005 §1).

/** Who starts a household, and where. */
export interface OwnHouseholdContext {
  db: Database;
  clock: Clock;
  account: string;
  /** The instance's own terms, if it has any (ADR-0007 §2, clarification). */
  terms: { version: string } | null;
  /** Which languages the household can have (ADR-0016 §1). */
  flags?: Flags;
}

/** Why an account can't start one now. */
type NotNow =
  /**
   * Its e-mail address isn't confirmed (ADR-0010 §1), as a managed account's isn't (§7), or it has a
   * birth date, so it is a child's: a head is an adult (§1, §7).
   */
  | { ok: false; error: 'not-allowed' }
  /** A head signs in with two factors, from the start (ADR-0010 §3). */
  | { ok: false; error: 'two-factors' }
  /** It would make them a head, whose powers wait after a recovery with a code (ADR-0030 §2). */
  | RecoveryWaits;

/** What is read of the account itself. */
const own = {
  name: accounts.name,
  verified: accounts.emailVerified,
  birthDate: accounts.birthDate,
  termsVersion: accounts.termsVersion,
};

/** Whether the account in `row` accepts the terms with the household: not a version it did before. */
const asksTerms = ({ terms }: OwnHouseholdContext, row: { termsVersion: string | null }) =>
  terms !== null && row.termsVersion !== terms.version;

/** Whether the account, read as `row`, may start a household now, read through `db`. */
async function mayStart(
  { clock, account }: OwnHouseholdContext,
  db: Database | Transaction,
  row: { verified: boolean; birthDate: string | null },
): Promise<{ ok: true } | NotNow> {
  if (!row.verified || row.birthDate !== null) return { ok: false, error: 'not-allowed' };
  if (await recoveryWait({ db, clock }, account)) return { ok: false, error: 'recovery-wait' };
  if (!hasTwoFactors(await signInMethods(db, account))) return { ok: false, error: 'two-factors' };
  return { ok: true };
}

type OwnHouseholdToCreateResult =
  /** The account's name, which the head's starts as, and whether the terms are to be accepted. */
  { ok: true; name: string; asksTerms: boolean } | NotNow;

/** What the form for starting a household needs to know of the account (ADR-0007 §2). */
export async function ownHouseholdToCreate(
  context: OwnHouseholdContext,
): Promise<OwnHouseholdToCreateResult> {
  const [row] = await context.db.select(own).from(accounts).where(eq(accounts.id, context.account));
  if (!row) throw new Error('A session without its account.');
  const may = await mayStart(context, context.db, row);
  return may.ok ? { ok: true, name: row.name, asksTerms: asksTerms(context, row) } : may;
}

/** A field of the form: the new household's, or the terms. */
export type OwnHouseholdField = NewHouseholdField | 'terms';

type CreateOwnHouseholdResult =
  | { ok: true; householdId: string }
  | NotNow
  /** The fields that aren't valid. */
  | { ok: false; error: 'invalid'; fields: OwnHouseholdField[] };

/** What each form that is opened carries, so that sending it twice is known (ADR-0019 §6). */
const formKey = v.pipe(v.string(), v.uuid());

/**
 * The id of the household that `account` creates with the form of `key`: the same each time that
 * form is sent, and never the id of anyone else's household, whatever key is sent.
 */
function householdOf(account: string, key: string): string {
  const hash = createHash('sha256').update(`${account} ${key}`).digest('hex');
  // As a UUID of version 8, the one for ids made in a way of one's own.
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `8${hash.slice(13, 16)}`,
    `8${hash.slice(17, 20)}`,
    hash.slice(20, 32),
  ].join('-');
}

const accepted = v.object({ terms: v.literal(true) });

/**
 * Creates a household with the signed-in account as its only head, as the first step of onboarding
 * does for a new account (ADR-0007 §2, ADR-0010 §1, §3). The account's row is held, so a form with
 * the same `key` sent twice, also at the same moment, creates one household.
 */
export async function createOwnHousehold(
  context: OwnHouseholdContext,
  key: string,
  input: unknown,
): Promise<CreateOwnHouseholdResult> {
  if (!v.is(formKey, key)) return { ok: false, error: 'not-allowed' };
  const { account, clock, terms } = context;
  return context.db.transaction(async (tx): Promise<CreateOwnHouseholdResult> => {
    const [row] = await tx.select(own).from(accounts).where(eq(accounts.id, account)).for('update');
    if (!row) throw new Error('A session without its account.');
    const may = await mayStart(context, tx, row);
    if (!may.ok) return may;
    const householdId = householdOf(account, key);
    if ((await accountHouseholds(tx, account)).includes(householdId))
      return { ok: true, householdId };
    const asked = asksTerms(context, row);
    const fields: OwnHouseholdField[] = invalidHouseholdFields(input, context.flags);
    if (asked && !v.is(accepted, input)) fields.push('terms');
    if (fields.length > 0) return { ok: false, error: 'invalid', fields };
    const created = await createHousehold(
      {
        db: tx,
        actor: { account, twoFactor: true },
        account: await accountOf(tx, account),
        flags: context.flags,
      },
      input,
      householdId,
    );
    if (!created.ok) throw new Error(`No household was created: ${created.error}.`);
    if (asked && terms) {
      const termsAcceptedAt = new Date(clock.now().epochMilliseconds);
      await tx
        .update(accounts)
        .set({ termsVersion: terms.version, termsAcceptedAt })
        .where(eq(accounts.id, account));
    }
    return { ok: true, householdId };
  });
}
