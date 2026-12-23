import {
  activityLog,
  householdPaused,
  inHousehold,
  members,
  nextVersion,
  openHouseholds,
  profileGuardians,
  type Transaction,
} from '@householdr/db';
import { householdDate, isAdultOn } from '@householdr/domain';
import { eq } from 'drizzle-orm';
import { notifyCameOfAge } from '../notifications/notify';
import { planningOf, type Planning } from '../plans/planning';
import type { Clock, Logger } from '../ports';
import { basisOf, shareColumns, type ShareRow } from '../shares/member-share';
import { keepDefaultShare } from '../shares/share-changes';
import type { HouseholdsContext } from './context';
import { eachHousehold } from './each-household';

/**
 * Makes an adult of every child who is 18 or older, by the birth date kept for them and the date in
 * the household's time zone (ADR-0010 §7), household by household. It looks at who is 18 by now, not
 * at whose birthday it is, so it catches up on days it missed, and running twice changes nothing
 * more (CODE-19). A closed household is left alone, and a paused one waits until it goes on
 * (§7, clarification). One household's error doesn't keep the others from their turn
 * (`eachHousehold`).
 */
export async function makeGrownChildrenAdults(
  context: HouseholdsContext & { clock: Clock; logger: Logger },
) {
  const failure = { logger: context.logger, event: 'coming-of-age.failed' };
  await eachHousehold(await openHouseholds(context.db), failure, (householdId) =>
    makeGrownAdultsIn(context, householdId),
  );
}

/** Makes an adult of every child of household `householdId` who is 18 or older, unless it is paused. */
export async function makeGrownAdultsIn(
  context: HouseholdsContext & { clock: Clock },
  householdId: string,
) {
  await inHousehold(context.db, householdId, async (tx) => {
    const planning = await planningOf(tx, { lock: true });
    if (await householdPaused(tx, householdId)) return;
    const now = context.clock.now();
    const today = householdDate(now, planning.calendar.timeZone);
    const children = await tx
      .select({ ...shareColumns, leftAt: members.leftAt })
      .from(members)
      .where(eq(members.role, 'child'))
      .orderBy(members.id)
      .for('update');
    for (const child of children) {
      if (child.birthDate === null) throw new Error('A child without a birth date.');
      if (!isAdultOn(Temporal.PlainDate.from(child.birthDate), today)) continue;
      await comeOfAge(tx, planning, now, { householdId, child });
    }
  });
}

/**
 * Makes an adult of `child`, who is 18: their birth date goes, as adults have none (ADR-0012 §2), and
 * so does the guardianship of their profile (ADR-0029). The weeks whose plan is published keep the
 * share they were planned with, and who does what in them stays (ADR-0001 §4). The heads and the
 * guardians are told, and the activity log says so, as done by nobody (ADR-0014 §2, ADR-0018 §5,
 * clarifications); of a former member neither does. Its caller holds the planning lock and the
 * member's row.
 */
async function comeOfAge(
  tx: Transaction,
  planning: Planning,
  now: Temporal.Instant,
  { householdId, child }: { householdId: string; child: ShareRow & { leftAt: Date | null } },
) {
  const memberId = child.id;
  await keepDefaultShare(tx, planning, now, {
    householdId,
    memberId,
    basis: basisOf(child),
    set: child.sharePercent,
  });
  await tx
    .update(members)
    .set({ role: 'adult', birthDate: null, version: nextVersion(members) })
    .where(eq(members.id, memberId));
  if (child.leftAt === null) {
    await notifyCameOfAge(tx, { householdId, at: now }, memberId);
    await tx.insert(activityLog).values({
      householdId,
      at: new Date(now.epochMilliseconds),
      action: 'member.came-of-age',
      subjectId: memberId,
    });
  }
  await tx.delete(profileGuardians).where(eq(profileGuardians.memberId, memberId));
}
