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
import { and, eq, isNotNull } from 'drizzle-orm';
import { endGuardianship } from '../accounts/take-over';
import { endApproval } from '../completions/approval';
import { countFromNextMonth } from '../figures/figures-from';
import { notifyCameOfAge } from '../notifications/notify';
import { planningOf, type Planning } from '../plans/planning';
import type { Clock, Logger } from '../ports';
import { basisOf, shareColumns, type ShareRow } from '../shares/member-share';
import { keepDefaultShare } from '../shares/share-changes';
import { dropProfileRequests } from './guardians';
import { isClosed } from './closing';
import type { HouseholdsContext } from './context';
import { eachHousehold } from './each-household';

/**
 * Makes an adult of every child who is 18 or older, by the birth date kept for them and the date in
 * the household's time zone (ADR-0010 §7), household by household. It looks at who is 18 by now, not
 * at whose birthday it is, so it catches up on days it missed, and running twice changes nothing
 * more (CODE-19). A closed household is left alone, and a paused one waits until it goes on
 * (§7, clarification). One household's error doesn't keep the others from their turn
 * (`eachHousehold`), nor does it keep the accounts that are a child's in no household from theirs,
 * and nor does one such account's error (CODE-3).
 */
export async function makeGrownChildrenAdults(
  context: HouseholdsContext & { clock: Clock; logger: Logger },
) {
  const failure = { logger: context.logger, event: 'coming-of-age.failed' };
  try {
    await eachHousehold(await openHouseholds(context.db), failure, (householdId) =>
      makeGrownAdultsIn(context, householdId),
    );
  } finally {
    await makeGrownAccountsAdults(context, failure);
  }
}

/**
 * The accounts that no household has as a child's: those in none, and those whose profile a head made
 * an adult's already. They are a child's until their 18th birthday in UTC, for want of a time zone.
 * One account's error is logged by its id, and the job fails once all had their turn.
 */
async function makeGrownAccountsAdults(
  { db, clock }: HouseholdsContext & { clock: Clock },
  { logger, event }: { logger: Logger; event: string },
) {
  const today = householdDate(clock.now(), 'UTC');
  const children = await db
    .select({ id: accounts.id, birthDate: accounts.birthDate })
    .from(accounts)
    .where(isNotNull(accounts.birthDate));
  let failed = 0;
  for (const { id, birthDate } of children) {
    if (birthDate === null || !isAdultOn(Temporal.PlainDate.from(birthDate), today)) continue;
    try {
      if (await isChildSomewhere(db, id)) continue;
      await db.transaction((tx) => endChildsAccount(tx, id));
    } catch (error) {
      failed += 1;
      logger.error(event, { account: id }, error);
    }
  }
  if (failed > 0) throw new Error(`${event}: ${String(failed)} accounts`);
}

/** Whether account `id` is still a child's in one of its households, which then makes the change. */
async function isChildSomewhere(db: HouseholdsContext['db'], id: string) {
  for (const household of await accountHouseholds(db, id)) {
    const children = await inHousehold(db, household, (tx) =>
      tx.$count(members, and(eq(members.accountId, id), eq(members.role, 'child'))),
    );
    if (children > 0) return true;
  }
  return false;
}

/**
 * Makes account `id`, of a child who is 18, an adult's: its birth date goes (ADR-0010 §7). One that
 * is still managed has no guardians any more either; it works on where it is signed in, and is asked
 * for an address of its own. It holds the account as taking it over does.
 */
async function endChildsAccount(tx: Transaction, id: string) {
  const [account] = await tx
    .update(accounts)
    .set({ birthDate: null })
    .where(eq(accounts.id, id))
    .returning({ managed: accounts.managed });
  if (account?.managed) await endGuardianship(tx, id);
}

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
 * so does the guardianship of their profile (ADR-0029). Their account loses the date too. The weeks
 * whose plan is published keep the share they were planned with, and who does what in them stays
 * (ADR-0001 §4). The heads and the guardians are told, unless the child is a former member
 * (ADR-0014 §2, clarification). What they did that waits for a head's approval is approved, and
 * nobody is told of that (ADR-0006 §4, clarification). Its caller holds the planning lock and the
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
  // Before the role: only a child's completions can wait for approval.
  await endApproval(tx, memberId);
  await tx
    .update(members)
    .set({ role: 'adult', birthDate: null, version: nextVersion(members) })
    .where(eq(members.id, memberId));
  if (child.accountId !== null) await endChildsAccount(tx, child.accountId);
  if (child.leftAt === null) await notifyCameOfAge(tx, { householdId, at: now }, memberId);
  // What they did as a child counts in no figure (ADR-0052 §3).
  await countFromNextMonth(tx, now);
  await dropProfileRequests(tx, memberId);
  await tx.delete(profileGuardians).where(eq(profileGuardians.memberId, memberId));
}
