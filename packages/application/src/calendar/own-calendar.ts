import { createHash } from 'node:crypto';
import { accounts, accountSuspended, calendarAddresses, type Database } from '@householdr/db';
import { and, eq, not } from 'drizzle-orm';
import * as v from 'valibot';
import { isAnyTime, ownWeeks, whenOf, type OwnWeek } from '../plans/own-weeks';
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
  const { db, clock, flags } = context;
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
  const households = await ownWeeks({ db, clock, flags }, holder.id);
  const several = households.length > 1;
  const entries = households.flatMap(({ name, member, weeks }) =>
    weeks.flatMap((week) => entriesOf(week, member.id, several ? name : null)),
  );
  return { culture: holder.culture, entries };
}

/** The entries of `member`'s tasks in `week`. */
function entriesOf({ week, own }: OwnWeek, member: string, household: string | null) {
  const anyTime = own.filter((task) => isAnyTime(task, week));
  const entries = own
    .filter((task) => !anyTime.includes(task))
    .map((own): CalendarEntry => ({ id: own.id, household, task: own.task, ...whenOf(own, week) }));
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
