import {
  activityLog,
  closedHouseholds,
  households,
  inHousehold,
  members,
  openHouseholds,
  type Transaction,
} from '@householdr/db';
import { and, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm';
import { planningOf } from '../plans/planning';
import type { Clock, Logger } from '../ports';
import { shareColumns } from '../shares/member-share';
import type { HouseholdsContext } from './context';
import { eachHousehold } from './each-household';
import { emptyProfile } from './empty-profile';
import { anotherGuardianHasASay } from './guardians';

/**
 * Deletes from household `householdId` the name of every former member who shows as "Former member"
 * and whom nobody can show by name any more, with all else the profile says about them
 * (`emptyProfile`): they had an account, and none is kept that could change the choice (ADR-0012 §5,
 * ADR-0018 §2, clarifications). One who never had an account keeps it until a head deletes the profile
 * (ADR-0012 §6, clarification). A former child's profile is kept while a guardian still decides about
 * it (`isStillDecided`), unless it is one of `profiles`, which an account being deleted had: then only
 * those go, at once. Returns how many names went. Its caller holds the household's planning lock,
 * which comes before a member's.
 */
export async function forgetFormerNames(
  tx: Transaction,
  now: Temporal.Instant,
  householdId: string,
  profiles?: readonly string[],
): Promise<number> {
  const found = await tx
    .select(shareColumns)
    .from(members)
    .where(
      and(
        isNotNull(members.leftAt),
        eq(members.showsName, false),
        eq(members.hadAccount, true),
        isNull(members.formerAccountId),
        ne(members.name, ''),
        profiles && inArray(members.id, [...profiles]),
      ),
    )
    .for('update');
  const forgotten: typeof found = [];
  for (const row of found) {
    if (profiles || !(await isStillDecided(tx, row.id))) forgotten.push(row);
  }
  // The household may be gone since its caller listed it, and nobody is in it then.
  if (forgotten.length === 0) return 0;
  const planning = await planningOf(tx);
  for (const row of forgotten) await emptyProfile(tx, { householdId, planning, now }, row);
  return forgotten.length;
}

/**
 * Whether a guardian still decides about the profile of `child`, a former member: one with a say in
 * it (ADR-0029), other than the head who removed the child (ADR-0012 §5, clarification). Any of them,
 * if the activity log doesn't say who that was: before the household started, or once that head's own
 * profile is gone. A child never leaves by themself (ADR-0010 §10).
 */
async function isStillDecided(tx: Transaction, child: string): Promise<boolean> {
  const [removal] = await tx
    .select({ actor: activityLog.actorId })
    .from(activityLog)
    .where(and(eq(activityLog.subjectId, child), eq(activityLog.action, 'member.removed')));
  return anotherGuardianHasASay(tx, { child, actor: removal?.actor ?? null });
}

/**
 * Does `forgetFormerNames` in every household, closed ones included, for the names that no account's
 * deletion takes along: of someone whose account was unlinked before a head removed them, and from
 * before names were deleted. Returns how many went. Running twice deletes nothing more (CODE-19), and
 * one household's error doesn't keep the others' from being deleted (`eachHousehold`).
 */
export async function deleteFormerNames(
  context: HouseholdsContext & { clock: Clock; logger: Logger },
): Promise<number> {
  const { db, clock, logger } = context;
  const all = [...(await openHouseholds(db)), ...(await closedHouseholds(db))];
  let count = 0;
  await eachHousehold(all, { logger, event: 'former-names.failed' }, async (householdId) => {
    count += await inHousehold(db, householdId, async (tx) => {
      // As the planning lock (`planningOf`), but one deleted since it was listed is no error.
      const [found] = await tx.select({ id: households.id }).from(households).for('no key update');
      return found ? forgetFormerNames(tx, clock.now(), householdId) : 0;
    });
  });
  return count;
}
