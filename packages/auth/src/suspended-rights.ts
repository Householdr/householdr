import {
  accountDeletionOf,
  accountExport,
  accountNamed,
  deleteAccount,
  guardianExport,
  guardiansOf,
  leaveHousehold,
  leaveOptions,
  membership,
  type Clock,
  type TemplateName,
} from '@householdr/application';
import { accountHouseholds, isSuspended, type Database, type JobQueue } from '@householdr/db';
import * as v from 'valibot';
import { holdForDeletion } from './account-deletion';
import { theAccount } from './suspension';

// What the operator does for someone whose account is suspended, once it is certain who asks: leave a
// household, delete the account, or get its data (ADR-0018 §2, clarification), by the use cases the
// app itself has for them. Anyone else does these in the app, but for a child's managed account: its
// data (ADR-0012 §6, clarification), and deleting it where its guardians can't (ADR-0033).

interface RightsContext {
  db: Database;
  clock: Clock;
}

/** What ending a membership needs besides: a household that closes tells its members (ADR-0035). */
interface EndingContext extends RightsContext {
  queue: JobQueue;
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
      /** The accounts of the guardians of a child's managed one, who have to agree (ADR-0033). */
      guardians?: string[];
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
  context: EndingContext,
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

/**
 * Deletes the account that `input` names, if it is suspended or a managed one: on the documents of its
 * guardians, all of whom the operator is certain agree (ADR-0033).
 */
export async function deleteByOperator(
  context: EndingContext,
  input: unknown,
  { shownAs, preview }: Ending,
): Promise<EndingResult> {
  const named = v.safeParse(accountNamed, input);
  const account = named.success ? await theAccount(context.db, named.output) : undefined;
  if (!account) return { ok: false, error: 'not-found' };
  if (!account.suspended && !account.managed) return { ok: false, error: 'not-suspended' };
  const deleting = {
    ...context,
    account: account.id,
    // The operator is certain who asks, in place of a recent sign-in.
    recentSignIn: true,
    byOperator: true,
    holdAccount: (tx: Parameters<typeof holdForDeletion>[0]) =>
      holdForDeletion(tx, {
        accountId: account.id,
        // Once someone made it their own, it is theirs to delete, unless they are suspended.
        ...(account.managed && {
          stillDue: async () => (await theAccount(tx, { account: account.id }))?.managed ?? false,
        }),
      }),
  };
  const page = await accountDeletionOf(deleting);
  if (!page.ok) return { ok: false, error: 'not-allowed' };
  const guardians = account.managed ? (await guardiansOf(context.db, account.id)).sort() : [];
  const households = [];
  for (const id of (await accountHouseholds(context.db, account.id)).sort()) {
    const left = await leaving(context, account.id, id);
    // A child doesn't leave: their profile stays (ADR-0010 §10, clarification).
    households.push(left?.ended ?? { household: id, closes: false, newHead: null });
  }
  const alone = page.profiles.filter((profile) => profile.unguarded);
  const unguarded = page.children.length + alone.length;
  if (!preview) {
    const { expected } = page;
    const result = await deleteAccount(deleting, { shownAs, expected });
    if (!result.ok) {
      // Without a session, that is what it says of a suspension lifted meanwhile.
      const lifted = result.error === 'signed-out';
      return { ok: false, error: lifted ? 'not-suspended' : 'changed' };
    }
  }
  return { ok: true, accountId: account.id, households, unguarded, guardians };
}

/** Which guardian asks for a child's data, by the id of their account (CODE-12). */
const asking = v.object({ guardian: v.optional(v.pipe(v.string(), v.uuid())) });

type ExportRefusal =
  | 'not-found'
  /** Its holder downloads it in the app. */
  | 'not-suspended'
  /** A child's managed account, whose data goes to a guardian: the operator says which. */
  | 'guardian-needed'
  /** That account doesn't guard this one, or this isn't a managed account. */
  | 'not-guardian'
  /** That guardian's own account is suspended, and guards nobody meanwhile (ADR-0018 §8). */
  | 'guardian-suspended';

type ExportResult = { ok: true; data: object } | { ok: false; error: ExportRefusal };

/**
 * The data of the account that `input` names, which nobody downloads in the app now: of one that is
 * suspended, as *Download my data* holds it (ADR-0012 §6); of a child's managed one, for the guardian
 * `input` names, only what a guardian may see (§6, clarification). An adult whose account is still
 * managed, as at 18 before it has an address of their own, has no guardians: it is theirs, whole.
 */
export async function exportByOperator(
  context: RightsContext & { templateName: TemplateName },
  input: unknown,
): Promise<ExportResult> {
  const named = v.safeParse(accountNamed, input);
  const asked = v.safeParse(asking, input);
  const account = named.success ? await theAccount(context.db, named.output) : undefined;
  if (!account) return { ok: false, error: 'not-found' };
  const guardian = asked.success ? asked.output.guardian : '';
  const childs = account.managed && account.birthDate !== null;
  if (childs && guardian === undefined) return { ok: false, error: 'guardian-needed' };
  if (guardian !== undefined) {
    const guardians = childs ? await guardiansOf(context.db, account.id) : [];
    if (!guardians.includes(guardian)) return { ok: false, error: 'not-guardian' };
    if (await isSuspended(context.db, guardian)) return { ok: false, error: 'guardian-suspended' };
  } else if (!account.suspended && !account.managed) {
    return { ok: false, error: 'not-suspended' };
  }
  const data =
    guardian === undefined
      ? await accountExport(context, account.id)
      : await guardianExport(context, account.id, guardian);
  return data ? { ok: true, data } : { ok: false, error: 'not-found' };
}
