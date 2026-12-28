import { createHash } from 'node:crypto';
import {
  accountHouseholds,
  accounts,
  accountSuspended,
  calendarAddresses,
  inHousehold,
  occurrences,
  type Database,
} from '@householdr/db';
import type { Window } from '@householdr/domain';
import { and, eq, inArray, not } from 'drizzle-orm';
import * as v from 'valibot';
import { defaultFlags } from '../flags/values';
import { householdAccess } from '../households/membership';
import { ownDaysIn } from '../plans/own-days';
import { viewPlan, type PlannedAssignment, type WeekPlan } from '../plans/view-plan';
import type { Clock, Flags } from '../ports';
import type { TaskName } from '../tasks/task-name';
import { isChildAnywhere } from './child-account';

/** What an address is stored as (ADR-0041 §2). */
export const calendarTokenHash = (token: string) =>
  createHash('sha256').update(token).digest('base64url');

/** A calendar address's token, as making one draws it: 32 random bytes. */
const calendarToken = v.pipe(v.string(), v.regex(/^[\w-]{43}$/));

/** An entry of someone's own calendar (ADR-0041 §1). */
export type CalendarEntry = {
  /** The same each time it is fetched, and in no other entry; it names nobody. */
  id: string;
  /** The household's name, for someone who belongs to more than one. */
  household: string | null;
} & (
  | {
      /** A task at set times, for its window. */
      kind: 'times';
      task: TaskName;
      start: Temporal.ZonedDateTime;
      end: Temporal.ZonedDateTime;
    }
  | {
      /** A task for certain days, from `start` until the day before `end`. */
      kind: 'days';
      task: TaskName;
      start: Temporal.PlainDate;
      end: Temporal.PlainDate;
    }
  | {
      /** The tasks that can be done any time in the plan week from `start` until the day before `end`. */
      kind: 'week';
      tasks: TaskName[];
      start: Temporal.PlainDate;
      end: Temporal.PlainDate;
    }
);

/**
 * The calendar at the address with `token` (ADR-0041 §1): its holder's own tasks, as the plan page
 * shows them, in the published plans of this week and the next, in each household they are in, and
 * their culture, to write them in. Null
 * for an address that doesn't work: ended, never made, or of someone suspended or not an adult (§3).
 * Being fetched isn't using the account or opening a household (§2).
 */
export async function ownCalendar(
  context: { db: Database; clock: Clock; flags?: Flags },
  token: unknown,
): Promise<{ culture: string; entries: CalendarEntry[] } | null> {
  const parsed = v.safeParse(calendarToken, token);
  if (!parsed.success) return null;
  const { db, clock, flags = defaultFlags } = context;
  const [holder] = await db
    .select({ id: accounts.id, culture: accounts.culture })
    .from(calendarAddresses)
    .innerJoin(accounts, eq(accounts.id, calendarAddresses.accountId))
    .where(
      and(
        eq(calendarAddresses.tokenHash, calendarTokenHash(parsed.output)),
        not(accountSuspended(accounts.id)),
      ),
    );
  // A child has none, whatever their other households (§3).
  if (!holder || (await isChildAnywhere(db, holder.id))) return null;
  const plans = [];
  for (const householdId of await accountHouseholds(db, holder.id)) {
    const member = await householdAccess(context, holder.id, householdId, { opens: false });
    // It closed, or they became a child in it, since it was looked at.
    if (!member || member === 'paused' || member.role === 'child') continue;
    const seen = await viewPlan({ db, clock, householdId, member });
    if (!seen.ok) continue;
    const weeks = [];
    for (const week of [seen.thisWeek, seen.nextWeek]) {
      // Heads see drafts on the page too, but they aren't in the calendar.
      if (week?.status !== 'published') continue;
      const own = week.members.find(({ id }) => id === member.id)?.assignments ?? [];
      const days = flags.isOn('tasks-own-days')
        ? await daysIn(db, householdId, { week, own, timeZone: seen.timeZone })
        : new Map<string, Window>();
      weeks.push({ week, own, days });
    }
    plans.push({ household: seen.household, member: member.id, weeks });
  }
  const several = plans.length > 1;
  const entries = plans.flatMap(({ household, member, weeks }) =>
    weeks.flatMap((week) => entriesOf(week, member, several ? household : null)),
  );
  return { culture: holder.culture, entries };
}

/** A published week, the member's own tasks in it, and the days of those that have some. */
interface OwnWeek {
  week: WeekPlan;
  own: PlannedAssignment[];
  days: Map<string, Window>;
}

/** The days of those of `own` that come several times in `week` (ADR-0038 §1), by occurrence. */
async function daysIn(
  db: Database,
  householdId: string,
  { week, own, timeZone }: { week: WeekPlan; own: PlannedAssignment[]; timeZone: string },
) {
  return inHousehold(db, householdId, async (tx) => {
    const daysOf = await ownDaysIn(tx, week, timeZone);
    const rows = await tx
      .select({ id: occurrences.id, task: occurrences.taskId, date: occurrences.date })
      .from(occurrences)
      .where(
        inArray(
          occurrences.id,
          own.map(({ occurrence }) => occurrence),
        ),
      );
    return new Map(
      rows.flatMap(({ id, task, date }) => {
        const days = daysOf({ task, date: Temporal.PlainDate.from(date) });
        return days ? [[id, days] as const] : [];
      }),
    );
  });
}

/** The entries of `member`'s tasks in `week`. */
function entriesOf(
  { week, own, days }: OwnWeek,
  member: string,
  household: string | null,
): CalendarEntry[] {
  const anyTime = own.filter((task) => !days.has(task.occurrence) && isAnyTime(task, week));
  const entries = own
    .filter((task) => !anyTime.includes(task))
    .map(({ id, occurrence, task, fixed, window }): CalendarEntry => {
      const { start, end } = days.get(occurrence) ?? window;
      if (fixed) return { id, household, kind: 'times', task, start, end };
      return { id, household, kind: 'days', task, ...daysOf(start, end) };
    });
  if (anyTime.length > 0) {
    entries.push({
      id: `${member}-${week.start.toString()}`,
      household,
      kind: 'week',
      tasks: anyTime.map(({ task }) => task),
      start: week.start,
      end: week.end,
    });
  }
  return entries;
}

/**
 * Whether it can be done until the week ends: not at set times, unless it was carried over from an
 * earlier week and has all of this one, nor a one-off due before then.
 */
function isAnyTime({ fixed, window }: PlannedAssignment, week: WeekPlan) {
  const { start, end } = daysOf(window.start, window.end);
  const untilItEnds = Temporal.PlainDate.compare(end, week.end) >= 0;
  return untilItEnds && (!fixed || Temporal.PlainDate.compare(start, week.start) <= 0);
}

/** The days a window has a part in, and the day after the last. */
function daysOf(start: Temporal.ZonedDateTime, end: Temporal.ZonedDateTime) {
  return {
    start: start.toPlainDate(),
    end: end.subtract({ nanoseconds: 1 }).toPlainDate().add({ days: 1 }),
  };
}
