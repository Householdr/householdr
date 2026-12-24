import {
  accountHouseholds,
  accounts,
  householdPaused,
  inHousehold,
  members,
  nextVersion,
  openHouseholds,
  profileGuardians,
  type Transaction,
} from '@householdr/db';
import { householdDate, isAdultOn } from '@householdr/domain';
import { and, eq, inArray, isNotNull, not } from 'drizzle-orm';
import { endApproval } from '../completions/approval';
import { notifyCameOfAge } from '../notifications/notify';
import { planningOf, type Planning } from '../plans/planning';
import type { Clock, Logger } from '../ports';
import { basisOf, shareColumns, type ShareRow } from '../shares/member-share';
import { keepDefaultShare } from '../shares/share-changes';
import { isClosed } from './closing';
import type { HouseholdsContext } from './context';
import { eachHousehold } from './each-household';

/**
 * Makes an adult of every child who is 18 or older, by the birth date kept for them and the date in
 * the household's time zone (ADR-0010 §7), household by household. It looks at who is 18 by now, not
 * at whose birthday it is, so it catches up on days it missed, and running twice changes nothing
 * more (CODE-19). A closed household is left alone, and a paused one waits until it goes on
 * (§7, clarification). One household's error doesn't keep the others from their turn
 * (`eachHousehold`). An account of a child's own that is in no household follows by itself.
 */
export async function makeGrownChildrenAdults(
  context: HouseholdsContext & { clock: Clock; logger: Logger },
) {
  await makeGrownAccountsAdults(context);
  const failure = { logger: context.logger, event: 'coming-of-age.failed' };
  await eachHousehold(await openHouseholds(context.db), failure, (householdId) =>
    makeGrownAdultsIn(context, householdId),
  );
}

/**
 * Whose account is their own and in no household: no longer a child's account from their 18th
 * birthday in UTC, as no household gives a time zone.
 */
async function makeGrownAccountsAdults({ db, clock }: HouseholdsContext & { clock: Clock }) {
  const today = householdDate(clock.now(), 'UTC');
  const children = await db
    .select({ id: accounts.id, birthDate: accounts.birthDate })
    .from(accounts)
    .where(and(isNotNull(accounts.birthDate), not(accounts.managed)));
  for (const { id, birthDate } of children) {
    if (birthDate === null || !isAdultOn(Temporal.PlainDate.from(birthDate), today)) continue;
    if ((await accountHouseholds(db, id)).length === 0) await forgetBirthDates(db, [id]);
  }
}

/**
 * Takes the birth date off `ids`, accounts of children who are 18 and whose account is their own: it
 * is an adult's from then on, who can start a household (ADR-0010 §1, §7). A managed account keeps
 * it, as every one has.
 */
const forgetBirthDates = (db: HouseholdsContext['db'] | Transaction, ids: readonly string[]) =>
  db
    .update(accounts)
    .set({ birthDate: null })
    .where(and(inArray(accounts.id, ids), not(accounts.managed)));

/**
 * Makes an adult of every child of household `householdId` who is 18 or older, unless it is closed or
 * paused.
 * It looks first without the lock, so that a household with nobody to change never waits for it.
 */
export async function makeGrownAdultsIn(
  context: HouseholdsContext & { clock: Clock },
  householdId: string,
) {
  await inHousehold(context.db, householdId, async (tx) => {
    const seen = await grownChildren(tx, await planningOf(tx), context.clock.now());
    if (seen.length === 0) return;
    const planning = await planningOf(tx, { lock: true });
    // It may have closed since it was listed.
    if ((await isClosed(tx)) || (await householdPaused(tx, householdId))) return;
    const now = context.clock.now();
    for (const child of await grownChildren(tx, planning, now, { lock: true })) {
      await comeOfAge(tx, planning, now, { householdId, child });
    }
  });
}

/** The children who are 18 or older at `now`, former members included; `lock` holds every child. */
async function grownChildren(
  tx: Transaction,
  { calendar }: Planning,
  now: Temporal.Instant,
  { lock = false } = {},
) {
  const query = tx
    .select({ ...shareColumns, leftAt: members.leftAt })
    .from(members)
    .where(eq(members.role, 'child'))
    .orderBy(members.id);
  const today = householdDate(now, calendar.timeZone);
  return (lock ? await query.for('update') : await query).filter(
    ({ birthDate }) => birthDate !== null && isAdultOn(Temporal.PlainDate.from(birthDate), today),
  );
}

/**
 * Makes an adult of `child`, who is 18: their birth date goes, as adults have none (ADR-0012 §2), and
 * so does the guardianship of their profile (ADR-0029). An account of their own loses it too. The weeks whose plan is published keep the
 * share they were planned with, and who does what in them stays (ADR-0001 §4). The heads and the
 * guardians are told, unless the child is a former member (ADR-0014 §2, clarification). What they
 * did that waits for a head's approval is approved, and nobody is told of that (ADR-0006 §4,
 * clarification). Its caller holds the planning lock and the member's row.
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
  // Before the role: only a child's completions can wait for approval.
  await endApproval(tx, memberId);
  await tx
    .update(members)
    .set({ role: 'adult', birthDate: null, version: nextVersion(members) })
    .where(eq(members.id, memberId));
  if (child.accountId !== null) await forgetBirthDates(tx, [child.accountId]);
  if (child.leftAt === null) await notifyCameOfAge(tx, { householdId, at: now }, memberId);
  await tx.delete(profileGuardians).where(eq(profileGuardians.memberId, memberId));
}
