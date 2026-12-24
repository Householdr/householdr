import {
  accountDeletionOf,
  accountExport,
  accountNamed,
  deleteAccount,
  leaveHousehold,
  leaveOptions,
  membership,
  type Clock,
  type TemplateName,
} from '@householdr/application';
import { accountHouseholds, type Database } from '@householdr/db';
import * as v from 'valibot';
import { holdForDeletion } from './account-deletion';
import { theAccount } from './suspension';

// What the operator does for someone whose account is suspended, once it is certain who asks: leave a
// household, delete the account, or get its data (ADR-0018 §2, clarification), by the use cases the
// app itself has for them. Anyone else does these in the app, but for the data of a child's managed
// account (ADR-0012 §6, clarification).

interface RightsContext {
  db: Database;
  clock: Clock;
}

interface Ending {
  /** How the history shows them, as the person chose (ADR-0012 §6). */
  shownAs: 'name' | 'former member';
  /** Changes nothing, and says what it would do. */
  preview: boolean;
}

/** What ending the account's membership does to a household. */
interface EndedHousehold {
  household: string;
  closes: boolean;
  /** The member who becomes head, if they were the last. */
  newHead: string | null;
}

type Refusal =
  /** Not one account named, or none that has that id or address. */
  | 'not-found'
  /** Its holder does it in the app. */
  | 'not-suspended'
  /** Not a member of that household who can leave it on their own, or a child's account. */
  | 'not-allowed'
  /** Something changed at that very moment, so nothing was done. */
  | 'changed';

type EndingResult =
  | {
      ok: true;
      accountId: string;
      households: EndedHousehold[];
      /** How many children’s profiles deleting it leaves without a guardian. */
      unguarded?: number;
    }
  | { ok: false; error: Refusal };

/** The suspended account the operator named. */
async function suspendedAccount(
  db: Database,
  input: unknown,
): Promise<{ ok: true; id: string } | { ok: false; error: Refusal }> {
  const named = v.safeParse(accountNamed, input);
  const found = named.success ? await theAccount(db, named.output) : undefined;
  if (!found) return { ok: false, error: 'not-found' };
  return found.suspended ? { ok: true, id: found.id } : { ok: false, error: 'not-suspended' };
}

/** Its member in `household`, and what leaving does there; null when it can't leave it. */
async function leaving({ db, clock }: RightsContext, account: string, household: string) {
  const member = await membership({ db, clock }, account, household);
  if (!member) return null;
  const options = await leaveOptions({ db, clock, householdId: household, member });
  if (!options.ok) return null;
  const { expected } = options;
  const closes = expected === 'closes' || expected === 'agreed';
  return {
    member,
    expected,
    ended: { household, closes, newHead: closes ? null : expected || null },
  };
}

/** Leaves the household in `input` for the suspended account it names. */
export async function leaveForSuspended(
  context: RightsContext,
  input: { account?: string; email?: string; household?: string },
  { shownAs, preview }: Ending,
): Promise<EndingResult> {
  const account = await suspendedAccount(context.db, input);
  if (!account.ok) return account;
  const { household = '' } = input;
  const left = await leaving(context, account.id, household);
  if (!left) return { ok: false, error: 'not-allowed' };
  const { member, expected, ended } = left;
  if (!preview) {
    const result = await leaveHousehold(
      { ...context, householdId: household, member, byOperator: true },
      { shownAs, expected },
    );
    if (!result.ok) {
      return { ok: false, error: result.error === 'not-allowed' ? 'not-allowed' : 'changed' };
    }
  }
  return { ok: true, accountId: account.id, households: [ended] };
}

/** Deletes the suspended account that `input` names. */
export async function deleteForSuspended(
  context: RightsContext,
  input: unknown,
  { shownAs, preview }: Ending,
): Promise<EndingResult> {
  const account = await suspendedAccount(context.db, input);
  if (!account.ok) return account;
  const deleting = {
    ...context,
    account: account.id,
    // The operator is certain who asks, in place of a recent sign-in.
    recentSignIn: true,
    byOperator: true,
    holdAccount: (tx: Parameters<typeof holdForDeletion>[0]) =>
      holdForDeletion(tx, { accountId: account.id }),
  };
  const page = await accountDeletionOf(deleting);
  if (!page.ok) return { ok: false, error: 'not-allowed' };
  const households = [];
  for (const id of (await accountHouseholds(context.db, account.id)).sort()) {
    const left = await leaving(context, account.id, id);
    if (left) households.push(left.ended);
  }
  if (!preview) {
    const { expected } = page;
    const result = await deleteAccount(deleting, { shownAs, expected });
    if (!result.ok) {
      // Without a session, that is what it says of a suspension lifted meanwhile.
      const lifted = result.error === 'signed-out';
      return { ok: false, error: lifted ? 'not-suspended' : 'changed' };
    }
  }
  return { ok: true, accountId: account.id, households, unguarded: page.children.length };
}

/**
 * The data of the account that `input` names, as *Download my data* holds it (ADR-0012 §6): of one
 * that is suspended, or managed, whose data nobody downloads in the app (§6, clarification).
 */
export async function exportByOperator(
  context: RightsContext & { templateName: TemplateName },
  input: unknown,
) {
  const named = v.safeParse(accountNamed, input);
  const account = named.success ? await theAccount(context.db, named.output) : undefined;
  if (!account) return { ok: false as const, error: 'not-found' as const };
  if (!account.suspended && !account.managed) {
    return { ok: false as const, error: 'not-suspended' as const };
  }
  const data = await accountExport(context, account.id);
  return data ? { ok: true as const, data } : { ok: false as const, error: 'not-found' as const };
}
