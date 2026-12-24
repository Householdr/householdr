import {
  accountDataHouseholds,
  accounts,
  accountSuspended,
  guardianRequests,
  households,
  inHousehold,
  members,
  nextVersion,
  type Database,
  type Transaction,
} from '@householdr/db';
import { householdDate } from '@householdr/domain';
import { eq } from 'drizzle-orm';
import * as v from 'valibot';
import { childBirthDate } from '../households/profile-fields';
import { planningOf } from '../plans/planning';
import type { Clock } from '../ports';
import { basisOf, shareColumns } from '../shares/member-share';
import { keepDefaultShare } from '../shares/share-changes';
import { canForGuarded } from './account';
import { accountWish, requestStands } from './guardian-requests';
import { guardiansOf } from './take-over';

// The birth date of a child's managed account, which its guardians keep, for all of the child's
// households at once (ADR-0010 §1, ADR-0012 §6, clarifications; ADR-0033).

interface BirthDateContext {
  db: Database;
  clock: Clock;
  /** The guardian signed in, or who asked the others for it. */
  guardian: string;
  /** The request the other guardians agreed to, if there are any. */
  request?: string;
}

/** The birth date kept for `child`, for a guardian who may correct it; null for anyone else. */
export async function birthDateToCorrect(
  { db, clock, guardian }: BirthDateContext,
  child: string,
): Promise<{ birthDate: string; others: boolean } | null> {
  if (!(await canForGuarded({ db, clock }, guardian, 'account.birthDate', child))) return null;
  const [row] = await db
    .select({ birthDate: accounts.birthDate })
    .from(accounts)
    .where(eq(accounts.id, child));
  if (!row?.birthDate) return null;
  return { birthDate: row.birthDate, others: (await guardiansOf(db, child)).length > 1 };
}

const correction = (today: Temporal.PlainDate) =>
  v.object({ child: v.pipe(v.string(), v.uuid()), birthDate: childBirthDate(today) });

export type CorrectBirthDateResult =
  | { ok: true }
  /** Not a day, one to come, or the birth date of someone 18 or older. */
  | { ok: false; error: 'invalid' }
  /** Not a guardian of the child who may, or not any more. */
  | { ok: false; error: 'not-allowed' }
  /** The child's account is suspended, so the operator does it by hand (ADR-0018 §2). */
  | { ok: false; error: 'suspended' }
  /** The other guardians have a say too, or didn't all agree yet (ADR-0033). */
  | { ok: false; error: 'guarded' }
  /** The sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' };

/** The account joined a household while its birth date was corrected, whose lock comes first. */
class Joined extends Error {}

/** How often it is tried again when the account joins a household meanwhile. */
const attempts = 3;

/**
 * Corrects the birth date of a child's managed account, and with it that of every profile linked to it
 * (ADR-0010 §1, clarification): its sole guardian at once, or once every other one agreed to
 * `request` (ADR-0033). The default share it gives changes from the next unpublished plan
 * (ADR-0001 §4). A date of 18 or older is refused: a birthday makes an adult, not a correction.
 */
export async function correctBirthDate(
  context: BirthDateContext & { recentSignIn: boolean },
  input: unknown,
): Promise<CorrectBirthDateResult> {
  const { db, clock } = context;
  const parsed = v.safeParse(correction(householdDate(clock.now(), 'UTC')), input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  if (!context.recentSignIn) return { ok: false, error: 'not-recent' };
  const { child } = parsed.output;
  const birthDate = parsed.output.birthDate.toString();
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await db.transaction((tx) => correct(tx, context, child, birthDate));
    } catch (error) {
      if (!(error instanceof Joined) || attempt === attempts) throw error;
    }
  }
}

async function correct(
  tx: Transaction,
  { clock, guardian, request }: BirthDateContext,
  child: string,
  birthDate: string,
): Promise<CorrectBirthDateResult> {
  // The households before the account, by id, as everything that needs both does; closed ones too,
  // which a head can still restore (ADR-0012 §6).
  const ids = (await accountDataHouseholds(tx, child)).toSorted();
  const there: string[] = [];
  for (const id of ids) {
    const [held] = await inHousehold(tx, id, (own) =>
      own.select({ id: households.id }).from(households).for('no key update'),
    );
    // Not one that was deleted since it was listed.
    if (held) there.push(id);
  }
  const [account] = await tx
    .select({ birthDate: accounts.birthDate, suspended: accountSuspended(accounts.id) })
    .from(accounts)
    .where(eq(accounts.id, child))
    .for('update');
  if (!account?.birthDate) return { ok: false, error: 'not-allowed' };
  if (!(await canForGuarded({ db: tx, clock }, guardian, 'account.birthDate', child))) {
    return { ok: false, error: 'not-allowed' };
  }
  if (account.suspended) return { ok: false, error: 'suspended' };
  if ((await guardiansOf(tx, child)).length > 1 || request !== undefined) {
    if (request === undefined) return { ok: false, error: 'guarded' };
    const stands = await requestStands(
      { db: tx, clock },
      request,
      accountWish(child, 'account.birth-date', birthDate),
    );
    if (stands === 'waiting') return { ok: false, error: 'guarded' };
    if (stands === 'lapsed') return { ok: false, error: 'not-allowed' };
  }
  if ((await accountDataHouseholds(tx, child)).some((id) => !ids.includes(id))) {
    throw new Joined('It joined a household meanwhile.');
  }
  // Whatever was asked of this child was asked about the date it had.
  await tx.delete(guardianRequests).where(eq(guardianRequests.childId, child));
  if (account.birthDate === birthDate) return { ok: true };
  await tx.update(accounts).set({ birthDate }).where(eq(accounts.id, child));
  for (const id of there) {
    await inHousehold(tx, id, (own) => correctProfileOf(own, clock.now(), id, child, birthDate));
  }
  return { ok: true };
}

/** Gives the child's profile in the household of `tx` the birth date too, and the share it gives. */
async function correctProfileOf(
  tx: Transaction,
  now: Temporal.Instant,
  householdId: string,
  child: string,
  birthDate: string,
) {
  const [row] = await tx
    .select(shareColumns)
    .from(members)
    .where(eq(members.accountId, child))
    .for('update');
  if (row?.role !== 'child') return;
  await keepDefaultShare(tx, await planningOf(tx), now, {
    ...{ householdId, memberId: row.id, basis: basisOf(row), set: row.sharePercent },
  });
  await tx
    .update(members)
    .set({ birthDate, version: nextVersion(members) })
    .where(eq(members.id, row.id));
}
