import {
  assignments,
  members,
  notificationPreferences,
  occurrences,
  plans,
  tasks,
  type Transaction,
} from '@householdr/db';
import { emailTime, householdDate, isSummarised, type QuietHours } from '@householdr/domain';
import { and, asc, eq, gt, inArray, isNotNull, lte, min, ne, sql } from 'drizzle-orm';
import type { Flags } from '../ports';
import { taskNameOf, type TaskName } from '../tasks/task-name';
import type { PlanDays } from './about';
import { quietHoursOf } from './preferences';

/**
 * A member's task in a week's summary: at set times, with its window as the plan has it; otherwise
 * with the day it is planned for, or none if it is from an earlier week and can be done any day, as
 * the plan's page says.
 */
export type SummarisedTask = { task: TaskName } & (
  | { start: Temporal.Instant; end: Temporal.Instant; day?: never }
  | { day: Temporal.PlainDate | null; start?: never; end?: never }
);

/** What a member still has to do in a published plan (ADR-0014 §2, clarification). */
export interface WeekSummary {
  week: PlanDays;
  tasks: SummarisedTask[];
}

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);
const asInstant = (date: Date) => Temporal.Instant.fromEpochMilliseconds(date.getTime());

/** Whether summaries go: once they are released, with the morning e-mail (ADR-0015 §4). */
const sendsSummaries = ({ flags }: { flags: Flags }) =>
  flags.isOn('week-summary') && flags.isOn('morning-email');

/** What a member's record says of the summaries they had: the last plan's, and when to try again. */
const had = { of: members.weekSummaryOf, retryAfter: members.weekSummaryRetryAfter };
interface Had {
  of: Date | null;
  retryAfter: Date | null;
}

/** Whether a member may get a plan's summary at `now`: none twice, nor just after one failed. */
const mayGet =
  ({ of, retryAfter }: Had, now: Temporal.Instant) =>
  ({ publishedAt }: { publishedAt: Temporal.Instant }) =>
    (of === null || Temporal.Instant.compare(publishedAt, asInstant(of)) > 0) &&
    (retryAfter === null || Temporal.Instant.compare(asInstant(retryAfter), now) <= 0);

/** The household's plans published so recently that a summary of them isn't too late at `now`. */
async function recentPlans(tx: Transaction, now: Temporal.Instant) {
  const rows = await tx
    .select({
      id: plans.id,
      weekStart: plans.weekStart,
      weekEnd: plans.weekEnd,
      publishedAt: plans.publishedAt,
    })
    .from(plans)
    // A day and some, of which `isSummarised` keeps the day.
    .where(gt(plans.publishedAt, asDate(now.subtract({ hours: 48 }))))
    .orderBy(asc(plans.weekStart));
  return rows.flatMap(({ publishedAt, ...plan }) =>
    publishedAt ? [{ ...plan, publishedAt: asInstant(publishedAt) }] : [],
  );
}

/**
 * The household's members for whom a summary is due to join the morning e-mail at `now` (ADR-0014
 * §2, clarification): adults who chose it before the plan was published, once their quiet hours have
 * ended since, in the household's `timeZone`. None while summaries don't go.
 */
export async function membersToSummarise(
  tx: Transaction,
  context: { flags: Flags },
  now: Temporal.Instant,
  timeZone: string,
): Promise<string[]> {
  if (!sendsSummaries(context)) return [];
  const recent = await recentPlans(tx, now);
  if (recent.length === 0) return [];
  const rows = await tx
    .select({
      member: members.id,
      since: notificationPreferences.weekSummarySince,
      quietStart: notificationPreferences.quietStart,
      quietEnd: notificationPreferences.quietEnd,
      ...had,
    })
    .from(members)
    .innerJoin(notificationPreferences, eq(notificationPreferences.accountId, members.accountId))
    .where(and(ne(members.role, 'child'), isNotNull(notificationPreferences.weekSummarySince)));
  return rows.flatMap(({ member, since, of, retryAfter, ...quiet }) => {
    if (!since) return [];
    const theirs = recent.filter(mayGet({ of, retryAfter }, now));
    const due = isDue({ since: asInstant(since), quiet: quietHoursOf(quiet), timeZone, now });
    return theirs.some(due) ? [member] : [];
  });
}

/** When a member's summaries come, and since when they chose them. */
interface Choice {
  since: Temporal.Instant;
  quiet: QuietHours;
  timeZone: string;
  now: Temporal.Instant;
}

/** Whether the morning e-mail that tells of a plan is due, for a member who gets its summary. */
const isDue =
  ({ since, quiet, timeZone, now }: Choice) =>
  ({ publishedAt }: { publishedAt: Temporal.Instant }) =>
    isSummarised(publishedAt, since, now) &&
    Temporal.Instant.compare(emailTime(publishedAt, quiet, timeZone), now) <= 0;

/** Whose summary an e-mail is to have, and of which plans. */
interface Reader {
  member: string;
  /** Their role: children get no chore e-mail (ADR-0014 §3). */
  role: string;
  /** Since when they chose it, or null if they didn't. */
  since: Temporal.Instant | null;
  quiet: QuietHours;
  timeZone: string;
  /**
   * For the same-day e-mail about a plan, the first day of its week: that plan's, already now, and
   * those still waiting of plans published before it, as only the last one they had is kept.
   */
  week?: string | null;
}

/**
 * Takes the summaries that are due for a member, for the e-mail being made (ADR-0014 §2,
 * clarification): in the morning, of every plan whose morning e-mail it is; or of the plan a same-day
 * e-mail is about and those before it. Each lists the open tasks the member has in the plan now, in
 * the order they can be done, but none that came to them today without notice, as nothing e-mails
 * them that day (§2, clarification). They are taken as a whole, so a job that runs again, or the
 * other e-mail, finds none (§7).
 */
export async function takeSummaries(
  tx: Transaction,
  context: { flags: Flags },
  { member, role, since, week, ...times }: Reader,
  now: Temporal.Instant,
): Promise<WeekSummary[]> {
  if (!sendsSummaries(context) || since === null || role === 'child') return [];
  // Held, so that the other e-mail doesn't take the same ones meanwhile.
  const [before] = await tx.select(had).from(members).where(eq(members.id, member)).for('update');
  if (!before) return [];
  const recent = await recentPlans(tx, now);
  const own = recent.find(({ weekStart }) => weekStart === week);
  const isUpToOwn = ({ publishedAt }: { publishedAt: Temporal.Instant }) =>
    own !== undefined &&
    Temporal.Instant.compare(publishedAt, own.publishedAt) <= 0 &&
    isSummarised(publishedAt, since, now);
  const summarised = recent
    .filter(mayGet(before, now))
    .filter(week === undefined ? isDue({ ...times, since, now }) : isUpToOwn);
  const last = summarised
    .toSorted((a, b) => Temporal.Instant.compare(a.publishedAt, b.publishedAt))
    .at(-1);
  if (!last) return [];
  await tx
    .update(members)
    .set({ weekSummaryOf: asDate(last.publishedAt), weekSummaryRetryAfter: null })
    .where(eq(members.id, member));
  const today = householdDate(now, times.timeZone).toString();
  const rows = await tx
    .select({
      plan: assignments.planId,
      name: tasks.name,
      template: tasks.template,
      timing: tasks.timing,
      date: occurrences.date,
      start: assignments.windowStart,
      end: assignments.windowEnd,
    })
    .from(assignments)
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .where(
      and(
        inArray(
          assignments.planId,
          summarised.map(({ id }) => id),
        ),
        eq(assignments.memberId, member),
        eq(occurrences.status, 'open'),
        gt(assignments.windowEnd, asDate(now)),
        sql`${assignments.unlistedOn} is distinct from ${today}`,
      ),
    )
    .orderBy(
      asc(occurrences.date),
      asc(assignments.windowStart),
      asc(tasks.name),
      asc(tasks.template),
      asc(assignments.id),
    );
  return summarised.flatMap(({ id, weekStart, weekEnd }) => {
    const theirs = rows.filter(({ plan }) => plan === id);
    if (theirs.length === 0) return [];
    return [
      {
        week: {
          first: Temporal.PlainDate.from(weekStart),
          last: Temporal.PlainDate.from(weekEnd).subtract({ days: 1 }),
        },
        tasks: theirs.map(({ timing, date, start, end, ...row }) => ({
          task: taskNameOf(row),
          ...(timing === 'fixed'
            ? { start: asInstant(start), end: asInstant(end) }
            : { day: date < weekStart ? null : Temporal.PlainDate.from(date) }),
        })),
      },
    ];
  });
}

/** Forgets of which plan a member had a summary, for a plan published by `until`, or any. */
export const forgetSummaries = (tx: Transaction, until?: Temporal.Instant) =>
  tx
    .update(members)
    .set({ weekSummaryOf: null, weekSummaryRetryAfter: null })
    .where(until ? lte(members.weekSummaryOf, asDate(until)) : isNotNull(members.weekSummaryOf));

/** Gives back the `summaries` of an e-mail that couldn't be sent, to be taken again from `again` on. */
export async function giveBackSummaries(
  tx: Transaction,
  member: string,
  summaries: readonly WeekSummary[],
  again: Temporal.Instant,
) {
  if (summaries.length === 0) return;
  const weeks = summaries.map(({ week }) => week.first.toString());
  const [first] = await tx
    .select({ publishedAt: min(plans.publishedAt) })
    .from(plans)
    .where(inArray(plans.weekStart, weeks));
  if (!first?.publishedAt) return;
  await tx
    .update(members)
    .set({
      // As if the last one they had was of a plan published just before.
      weekSummaryOf: asDate(asInstant(first.publishedAt).subtract({ milliseconds: 1 })),
      weekSummaryRetryAfter: asDate(again),
    })
    .where(eq(members.id, member));
}
