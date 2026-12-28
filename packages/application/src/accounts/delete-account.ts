import { createHash, randomInt } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import {
  accountDataHouseholds,
  accountGuardians,
  accountHouseholds,
  accounts,
  accountSuspended,
  households,
  inHousehold,
  members,
  notifications,
  parentalConsents,
  passes,
  profileGuardians,
  type Database,
  type Transaction,
} from '@householdr/db';
import { and, eq, inArray } from 'drizzle-orm';
import * as v from 'valibot';
import { releaseProfile } from '../households/account-link';
import type { TellingContext } from '../households/closing';
import { endOwnMembership, leavingOutcome } from '../households/end-own-membership';
import { forgetFormerNames } from '../households/former-names';
import {
  accountsOnlyGuardedBy,
  guardiansWithASay,
  hasGuardianHere,
  keepGuardians,
  profilesOnlyGuardedBy,
  type OnlyGuarded,
} from '../households/guardians';
import { startYearOf } from '../households/parental-consent';
import type { AccountContext } from '../notifications/preferences';
import type { Clock, Flags } from '../ports';
import { canForGuarded, canForOwnAccount } from './account';
import { recoveryWait, type MayWait, type RecoveryWaits } from './recovery-wait';
import { accountWish, endSay, requestStands } from './guardian-requests';
import { guardiansOf, takeOverStarted } from './take-over';

// Deleting an account (ADR-0010 §10, ADR-0012 §6, ADR-0018 §2, with their clarifications): one's own,
// or a child's managed one, for its guardian (ADR-0033).

/** What deleting `account` needs, or showing what that does. */
interface DeletionContext extends AccountContext, MayWait {
  clock: Clock;
  /** The guardian signed in, who asks it for a child's managed account; none for one's own. */
  guardian?: string;
  /** The request by which the other guardians agreed, when there are any (ADR-0033). */
  request?: string;
  /** Whether nobody asks, but the job that deletes inactive accounts, which warned of it (ADR-0012 §5). */
  inactive?: boolean;
  /** Whether who asks signed in, or confirmed it is them, in the last 10 minutes. */
  recentSignIn: boolean;
}

interface DeletingContext extends DeletionContext, TellingContext {
  /** For what becomes of the tasks they leave (ADR-0005 §4). */
  flags?: Flags;
  /**
   * Drops the account's e-mails and links that wait, and holds the account until `tx` ends, unless
   * it is gone already, or the session that asks has ended. Signing in is the authentication
   * package's, so this is too.
   */
  holdAccount: (tx: Transaction) => Promise<'held' | 'gone' | 'signed-out'>;
}

/** Why someone may not delete an account. */
type NotTheirs =
  | 'not-allowed'
  /** Another guardian has a say too, so nobody deletes it alone (ADR-0033). */
  | 'guarded'
  /** The child's account is suspended, so the operator deletes it by hand (ADR-0018 §2). */
  | 'suspended'
  /** The child is taking the account over, which no guardian stops (ADR-0043 §5). */
  | 'taking-over';

/**
 * Why who asks may not delete the account, or null if they may: everyone their own, a child too
 * (ADR-0018 §2, ADR-0010 §10), and a managed one only its sole guardian (ADR-0033), with two factors
 * and not while that waits after a recovery (ADR-0010 §3, ADR-0030 §2), nor while the child's account
 * is suspended or they are taking it over (ADR-0043 §5). The operator is certain who asks, and of the guardians' documents (ADR-0018 §6), and
 * an inactive account asks nobody's leave.
 * Whatever else refuses an account's deletion as a whole belongs here: the page and the deletion
 * both ask this first, and the deletion again once it holds the account.
 */
async function refusalOf(
  { clock, account, guardian, request, byOperator, inactive }: DeletionContext,
  db: Database | Transaction,
): Promise<NotTheirs | null> {
  if (byOperator || inactive) return null;
  if (guardian === undefined) {
    return (await canForOwnAccount(db, account, 'account.delete')) ? null : 'not-allowed';
  }
  if (!(await canForGuarded({ db, clock }, guardian, 'account.delete', account))) {
    return 'not-allowed';
  }
  const [child] = await db
    .select({ suspended: accountSuspended(accounts.id) })
    .from(accounts)
    .where(eq(accounts.id, account));
  if (child?.suspended) return 'suspended';
  if (await takeOverStarted(db, account)) return 'taking-over';
  if (request !== undefined) {
    // Read here before the account is held, and once more after, which is the time that counts.
    const stands = await db.transaction((tx) =>
      requestStands({ db: tx, clock }, request, accountWish(account, 'account.delete')),
    );
    if (stands === 'lapsed') return 'not-allowed';
    return stands === 'waiting' ? 'guarded' : null;
  }
  return (await guardiansOf(db, account)).length > 1 ? 'guarded' : null;
}

/** A household the account is in, and what deleting the account does to it. */
interface EndingMembership {
  /** The household's name. */
  household: string;
  /** Whether it closes, no other adult with an account being left. */
  closes: boolean;
  /** Whether it closes, every other head having agreed to delete it: they can restore it. */
  agreed: boolean;
  /** Who becomes head, by name, if the account is its last head's. */
  nextHead: string | null;
}

/** A child's profile that stays in its household, without the account (ADR-0010 §10, clarification). */
interface StayingProfile {
  /** The household's name. */
  household: string;
  /** Whether none of its guardians is in that household, who could act for it there. */
  unguarded: boolean;
}

/** A child whose profile or account only this account guards. */
interface UnguardedChild {
  /**
   * Neither for a profile in a household the account isn't in, which it sees nothing of (ADR-0018
   * §6); no household for a child's account without such a profile.
   */
  name: string | null;
  household: string | null;
}

/** What deleting the account does in one household. */
interface Effect {
  /** The household's id. */
  id: string;
  /** The account's member there now, if it has one. */
  self: { id: string; role: string } | null;
  ending: EndingMembership | null;
  /** The child's profile that stays there, in place of a membership that ends. */
  staying: StayingProfile | null;
  /** What ending that membership does to the household (`leavingOutcome`). */
  outcome: string;
  /** The children there with a profile that only the account guards. */
  children: OnlyGuarded[];
  /** Whether the account agreed there to a child's profile. */
  agreed: boolean;
  /** All of it in one line, to tell whether it changed since the page showed it. */
  says: string;
}

/** What deleting `account` does in the household of `tx`. */
async function effectIn(tx: Transaction, household: string, account: string): Promise<Effect> {
  const [self] = await tx
    .select({ id: members.id, role: members.role, household: households.name })
    .from(members)
    .innerJoin(households, eq(households.id, members.householdId))
    .where(eq(members.accountId, account));
  const staying =
    self?.role === 'child'
      ? { household: self.household, unguarded: !(await hasGuardianHere(tx, self.id, account)) }
      : null;
  const leaves = self && !staying;
  // As ending the membership names them.
  const { outcome, candidates } = leaves
    ? await leavingOutcome(tx, self)
    : { outcome: '', candidates: null };
  const alone = await profilesOnlyGuardedBy(tx, account);
  const [agreement] = await tx
    .select({ id: parentalConsents.id })
    .from(parentalConsents)
    .where(eq(parentalConsents.givenBy, account))
    .limit(1);
  return {
    id: household,
    self: self ? { id: self.id, role: self.role } : null,
    staying,
    ending: leaves
      ? {
          household: self.household,
          closes: outcome === 'closes',
          agreed: outcome === 'agreed',
          nextHead: candidates?.[0]?.name ?? null,
        }
      : null,
    outcome,
    children: alone,
    agreed: agreement !== undefined,
    says: [
      household,
      self ? `in:${staying ? `stays:${String(staying.unguarded)}` : outcome}` : 'out',
      ...alone.map(({ id }) => id).sort(),
    ].join(' '),
  };
}

/**
 * What `effects`, and the children's `guarded` accounts that only this one guards, come to, for the
 * page to send back. Only what they say matters: a household the account has left, where nothing
 * happens, isn't in it. Hashed, as it is only compared, so the page holds no ids of others; and so on
 * one line, as a browser sends line ends otherwise than given.
 */
const expectedOf = (effects: readonly Effect[], guarded: readonly { id: string }[]) =>
  createHash('sha256')
    .update(
      [
        ...effects
          .filter(({ self, children }) => self !== null || children.length > 0)
          .map(({ says }) => says),
        ...guarded.map(({ id }) => id).sort(),
      ].join(','),
    )
    .digest('base64url');

/** The children's accounts that only `account` guards, besides the profiles of `effects`. */
const guardedIn = (db: Database | Transaction, account: string, effects: readonly Effect[]) =>
  accountsOnlyGuardedBy(
    db,
    account,
    effects.flatMap(({ children }) => children),
  );

/** The households something of the account's is in, in the order deleting it takes them in. */
const householdsOf = async (db: Database | Transaction, account: string) =>
  (await accountDataHouseholds(db, account)).sort();

type AccountDeletionResult =
  | {
      ok: true;
      /** The households the account is in, by name. */
      households: EndingMembership[];
      /**
       * The profiles of a child that stay in their households, by the household's name; for a
       * guardian only in the households they are in (ADR-0018 §6).
       */
      profiles: StayingProfile[];
      /** Whether none of its guardians is in any one of the households left out of those. */
      unguardedElsewhere: boolean;
      /** The children left without a guardian: those named, by name, then any others. */
      children: UnguardedChild[];
      /** Whether it gave an agreement for a child, which is kept with its name and address. */
      agreed: boolean;
      /** Whether to confirm it is them before deleting it (ADR-0010 §6). */
      confirm: boolean;
      /** What this says deleting does, which the page sends back. */
      expected: string;
    }
  | { ok: false; error: 'not-allowed' }
  | { ok: false; error: 'suspended' }
  | { ok: false; error: 'taking-over' }
  /** The guardians decide together (ADR-0033); with what warns a sole guardian, for whoever asks. */
  | { ok: false; error: 'guarded'; unguardedElsewhere: boolean };

/**
 * What deleting the account does, for its page to say first (ADR-0010 §10, clarification):
 * the households it leaves, who becomes head of which or which close, and the children left without
 * a guardian. None of it stops the deletion.
 */
export async function accountDeletionOf(context: DeletionContext): Promise<AccountDeletionResult> {
  const { db, account, guardian } = context;
  const refusal = await refusalOf(context, db);
  if (refusal && refusal !== 'guarded') return { ok: false, error: refusal };
  const effects: Effect[] = [];
  for (const id of await householdsOf(db, account)) {
    effects.push(await inHousehold(db, id, (tx) => effectIn(tx, id, account)));
  }
  // A guardian sees nothing of a household they aren't in (ADR-0018 §6).
  const theirs = guardian === undefined ? null : await accountHouseholds(db, guardian);
  const sees = ({ id }: Effect) => theirs?.includes(id) ?? true;
  const unguardedElsewhere = effects.some((effect) => !sees(effect) && effect.staying?.unguarded);
  if (refusal) return { ok: false, error: refusal, unguardedElsewhere };
  const guarded = await guardedIn(db, account, effects);
  const byName = (a: string | null, b: string | null) =>
    a === null || b === null ? Number(a === null) - Number(b === null) : a.localeCompare(b);
  return {
    ok: true,
    households: effects
      .flatMap(({ ending }) => ending ?? [])
      .sort((a, b) => byName(a.household, b.household)),
    profiles: effects
      .filter(sees)
      .flatMap(({ staying }) => staying ?? [])
      .sort((a, b) => byName(a.household, b.household)),
    unguardedElsewhere,
    children: [
      ...effects.flatMap(({ ending, children }) =>
        children.map(({ name }) =>
          ending ? { name, household: ending.household } : { name: null, household: null },
        ),
      ),
      ...guarded.map(({ name }) => ({ name, household: null })),
    ].sort((a, b) => byName(a.name, b.name)),
    agreed: effects.some(({ agreed }) => agreed),
    confirm: !context.recentSignIn,
    expected: expectedOf(effects, guarded),
  };
}

/**
 * What deleting sends (CODE-12): how the history of every household the account is in shows the
 * person, one choice for all, and what the page said deleting does; and how often that page was
 * shown again because something had changed.
 */
const deletion = v.object({
  shownAs: v.picklist(['former member', 'name']),
  expected: v.string(),
  shownAgain: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)), 0),
});

/**
 * How often the page is shown again because deleting would do something else by now. After that it
 * goes through whatever it does, so nobody who keeps changing a household keeps someone from
 * deleting their account (ADR-0018 §2). The last time, the page says so.
 */
export const showsAgain = 2;

type DeleteAccountResult =
  | { ok: true }
  | { ok: false; error: NotTheirs }
  | RecoveryWaits
  /** The sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' }
  /** The session that asked for it has ended since. */
  | { ok: false; error: 'signed-out' }
  /** Not a way to be shown. */
  | { ok: false; error: 'invalid' }
  /** Deleting does something else by now than the page said, so nothing was done. */
  | { ok: false; error: 'changed' };

/** Undoes the whole deletion, with why. */
class Refused extends Error {
  constructor(readonly error: NotTheirs | 'changed' | 'signed-out') {
    super('The account was not deleted.');
  }
}

/**
 * Deletes the account, with everything that is only its own, at once and all or nothing
 * (ADR-0010 §10, ADR-0012 §6, ADR-0008 §9, clarifications). Each of its memberships ends as leaving
 * does (`endOwnMembership`), but a child's profile stays, without it, and its guardians there keep
 * guarding that. Its guardianships end, and the consents it gave keep the person's name and e-mail
 * address instead of the account (ADR-0012 §2, clarification). The households keep their records,
 * under the choice made here for those it is in, and before for those it had left; where that is
 * "Former member", the name goes too. Nothing is logged, and only heads are told, in the app, that a
 * member left; the members of a household that closes get an e-mail a day later, that it closed
 * (ADR-0035). Sent twice, it goes through twice (CODE-19).
 *
 * It takes the households first, one after another by id, each as its planning lock does (`planningOf`),
 * and then the account, as everything that needs both does. Nothing others do at the same time may
 * keep someone from deleting their account (ADR-0018 §2), so when the database gives up on it for
 * them, it is made again, whole.
 */
export async function deleteAccount(
  context: DeletingContext,
  input: unknown,
): Promise<DeleteAccountResult> {
  const refusal = await refusalOf(context, context.db);
  if (refusal) return { ok: false, error: refusal };
  if (!context.byOperator && (await recoveryWait(context, context.account))) {
    return { ok: false, error: 'recovery-wait' };
  }
  if (!context.recentSignIn) return { ok: false, error: 'not-recent' };
  const parsed = v.safeParse(deletion, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { shownAs, shownAgain } = parsed.output;
  const expected = shownAgain < showsAgain ? parsed.output.expected : null;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await context.db.transaction((tx) =>
        erase(tx, context, { showsName: shownAs === 'name', expected }),
      );
      return { ok: true };
    } catch (error) {
      if (error instanceof Refused) return { ok: false, error: error.error };
      if (attempt === attempts || !(error instanceof Joined || passes(error))) throw error;
      // Apart, so that two that gave way to each other don't meet again.
      await setTimeout(randomInt(longestPause));
    }
  }
}

/** A household it joined while it was being deleted, whose lock comes before the account's. */
class Joined extends Error {}

/** How often the deletion is made before its failure is told. */
const attempts = 5;

/** How long it waits at most before it is made again, in milliseconds. */
const longestPause = 200;

async function erase(
  tx: Transaction,
  context: DeletingContext,
  { showsName, expected }: { showsName: boolean; expected: string | null },
) {
  const { account, clock, queue, flags, holdAccount } = context;
  const ids = await householdsOf(tx, account);
  const effects: Effect[] = [];
  for (const id of ids) {
    const effect = await inHousehold(tx, id, (own) =>
      endIn(own, { householdId: id, clock, queue, flags }, account, showsName),
    );
    if (effect) effects.push(effect);
  }
  // Deleted already, such as by the same form sent twice.
  const held = await holdAccount(tx);
  if (held === 'gone') return;
  if (held === 'signed-out') throw new Refused('signed-out');
  // Nobody becomes its guardian any more, or makes it their own.
  const refusal = await refusalOf(context, tx);
  if (refusal) throw new Refused(refusal);
  // Held, it joins no household any more; one it joined since the first look isn't in what the page
  // said either.
  const now = await householdsOf(tx, account);
  const joined = now.some((id) => !ids.includes(id));
  const guarded = await guardedIn(tx, account, effects);
  if (expected !== null && (joined || expectedOf(effects, guarded) !== expected)) {
    throw new Refused('changed');
  }
  if (joined) throw new Joined('It joined a household meanwhile.');
  for (const { id, self, staying } of effects) {
    if (self && staying) await inHousehold(tx, id, (own) => keepGuardians(own, self.id, account));
  }
  await endSayOfAccounts(tx, account);
  const former: { household: string; profiles: string[] }[] = [];
  for (const id of ids) {
    const profiles = await inHousehold(tx, id, async (own) => {
      await detachGiver(own, account);
      return own
        .select({ id: members.id })
        .from(members)
        .where(eq(members.formerAccountId, account));
    });
    former.push({ household: id, profiles: profiles.map((profile) => profile.id) });
  }
  await startYearOf(tx, clock.now(), account);
  // The rest of the account's rows go with it, and its link to the households it left.
  await tx.delete(accounts).where(eq(accounts.id, account));
  // With it goes who could still change how a household shows them (ADR-0012 §5, clarification).
  for (const { household, profiles } of former) {
    await inHousehold(tx, household, (own) =>
      forgetFormerNames(own, clock.now(), household, profiles),
    );
  }
}

/** Ends the say of `account` in the managed accounts it guards, as stepping down does (ADR-0033). */
async function endSayOfAccounts(tx: Transaction, account: string) {
  const guarded = await tx
    .select({ child: accountGuardians.childId })
    .from(accountGuardians)
    .where(eq(accountGuardians.guardianId, account));
  for (const { child } of guarded) {
    await endSay(tx, account, { child, profiles: [] }, await guardiansOf(tx, child));
  }
}

/** The same in the children's profiles it guards in the household of `tx` (ADR-0029). */
async function endSayOfProfiles(tx: Transaction, account: string) {
  const guarded = await tx
    .select({ member: profileGuardians.memberId })
    .from(profileGuardians)
    .where(eq(profileGuardians.accountId, account));
  for (const { member } of guarded) {
    const guardians = (await guardiansWithASay(tx, member)).map((guardian) => guardian.account);
    await endSay(tx, account, { profiles: [member] }, guardians);
  }
}

/**
 * Ends what `account` has in the household of `tx`, and returns what that did; null when the
 * household was deleted since it was listed, with all of it.
 */
async function endIn(
  tx: Transaction,
  household: { householdId: string; clock: Clock; flags: Flags | undefined } & TellingContext,
  account: string,
  showsName: boolean,
): Promise<Effect | null> {
  // As the planning lock (`planningOf`), but a household that is gone is no reason to stop.
  const [open] = await tx.select({ id: households.id }).from(households).for('no key update');
  if (!open) return null;
  const effect = await effectIn(tx, household.householdId, account);
  const { self, ending, outcome } = effect;
  await endSayOfProfiles(tx, account);
  await tx.delete(profileGuardians).where(eq(profileGuardians.accountId, account));
  if (self && !ending) await releaseProfile(tx, household.clock, self.id);
  if (self && ending) {
    const ended = await endOwnMembership(tx, household, self.id, {
      showsName,
      successor: null,
      expected: outcome,
    });
    if (!ended.ok) throw new Error(`A membership that couldn’t end: ${ended.error}`);
  }
  // Theirs alone, in the household they were in now or before (ADR-0012 §6).
  const theirs = tx
    .select({ id: members.id })
    .from(members)
    .where(eq(members.formerAccountId, account));
  await tx.delete(notifications).where(inArray(notifications.memberId, theirs));
  return effect;
}

/**
 * Detaches the consents `account` gave in the household of `tx` from it: they keep the person's
 * name and e-mail address instead, as the account has them now (ADR-0012 §2, clarification). Its
 * caller holds the account. Copied by the database, so neither is ever a query's parameter.
 */
async function detachGiver(tx: Transaction, account: string) {
  await tx
    .update(parentalConsents)
    .set({ givenBy: null, giverName: accounts.name, giverEmail: accounts.email })
    .from(accounts)
    .where(and(eq(parentalConsents.givenBy, accounts.id), eq(accounts.id, account)));
}
