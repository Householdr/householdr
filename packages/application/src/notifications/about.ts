import {
  assignments,
  completionCredits,
  completions,
  headProposals,
  households,
  members,
  occurrences,
  plans,
  swaps,
  tasks,
  type SwapStatus,
  type Transaction,
} from '@householdr/db';
import {
  householdDate,
  joinsGathering,
  weekHasBegun,
  type NotificationKind,
  type OverviewLater,
} from '@householdr/domain';
import { and, eq, inArray } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { headsToAgree } from '../households/closing';
import { shownName } from '../households/former-members';
import { childrenAnsweredFor } from '../households/guardians';
import { onlyMemberOf } from '../households/household-of-one';
import { taskNameOf, type TaskName } from '../tasks/task-name';

/** The first and the last day of a plan's week. */
export interface PlanDays<Day = Temporal.PlainDate> {
  first: Day;
  last: Day;
}

/** A fixed task a reminder names, with when its window closes, in the household's time zone. */
type RemindedTask<Time> = TaskName & { until: Time };

/** A fixed task an e-mail names, with its window (ADR-0014 §5, clarification). */
export type TaskWindow = TaskName & { start: Temporal.Instant; end: Temporal.Instant };

/** A fixed task the morning e-mail lists, with the name of whose it is, if not the reader's own. */
export type ReminderWindow = TaskWindow & { member?: string };

/**
 * What a notification is about, which its sentence says in the reader's words when it is shown
 * (ADR-0014 §6, §7, clarifications): the week of the plan it is about; for a changed plan, how many
 * of the reader's tasks changed, never why (§2); and for a swap's, the member on the other side of
 * it as the household sees them, none for a former member (ADR-0012 §6), and the tasks given and,
 * for a trade, taken in return. A swap proposed to the reader that no longer applies says so when
 * they open it (ADR-0019 §6; ADR-0014 §2, clarification), and says to whom it was proposed if that is
 * someone without an account, in whose place the reader is told; there it also says that it was
 * answered, never by whom or what (ADR-0047 §2). One of the reader's that closed names
 * only the task they offered: never who was on the other side, so never that they left, nor why
 * (ADR-0018 §8). That a member is no longer in the household names them as the household's history
 * does, none for a former member who didn't choose their name (ADR-0014 §2, clarification), and so
 * does the end of a guardianship the member whose profile became an adult's (ADR-0029), and turning
 * 18 who did (ADR-0010 §7). Being named or proposed as head needs nothing more: the reader is who
 * was, and neither does the household's deletion, which its page tells more of, nor what waits for
 * approval, which the page it leads to shows. A reminder names the reader's tasks to do, soonest
 * due first, and by when: none if they were removed since; and, if they aren't the reader's own, the
 * member without an account whose they are, as the household shows them (§2, clarification). The
 * daily overview says how many tasks they have that day, and how many can wait and by when
 * (ADR-0046). A published plan says so when the reader
 * lives alone, as nobody else sees it then (ADR-0036 §2).
 */
export type NotificationAbout<Day = Temporal.PlainDate, Time = Temporal.PlainDateTime> =
  | { kind: 'plan.drafted'; week: PlanDays<Day> }
  | { kind: 'plan.published'; week: PlanDays<Day>; alone?: true }
  | { kind: 'plan.changed'; week: PlanDays<Day>; count: number }
  | (SwapAbout<Day> & {
      kind: 'swap.proposed';
      applies: boolean;
      to?: string | null;
      answered?: true;
    })
  | (SwapAbout<Day> & { kind: 'swap.accepted' | 'swap.declined' })
  | { kind: 'swap.closed'; week: PlanDays<Day>; give: TaskName }
  | {
      kind: 'membership.ended' | 'guardianship.ended' | 'member.came-of-age';
      member: string | null;
    }
  | {
      kind:
        | 'head.named'
        | 'head.proposed'
        | 'deletion.started'
        | 'deletion.restored'
        | 'completion.waiting';
    }
  | {
      kind: 'daily.overview';
      count: number;
      later: (Omit<OverviewLater, 'by'> & { by: Day }) | null;
    }
  | { kind: 'reminder.due'; member?: string | null; tasks: RemindedTask<Time>[] };

/** What a swap's notification is about. */
interface SwapAbout<Day> {
  week: PlanDays<Day>;
  member: string | null;
  give: TaskName;
  take: TaskName | null;
}

/** A stored notification, with whom it is for and the plan it is about, if any. */
interface Stored {
  memberId: string;
  kind: NotificationKind;
  weekStart: string | null;
  weekEnd: string | null;
  swapId: string | null;
  changed: string[] | null;
  reminded: string[] | null;
  later: (Omit<OverviewLater, 'by'> & { by: string }) | null;
  subjectId: string | null;
}

/** The days of a plan from its start and its end, which is the first day of the next week. */
const daysOf = ({ weekStart, weekEnd }: Stored): PlanDays => {
  if (weekStart === null || weekEnd === null) throw new Error('A plan’s notification without it.');
  return {
    first: Temporal.PlainDate.from(weekStart),
    last: Temporal.PlainDate.from(weekEnd).subtract({ days: 1 }),
  };
};

/** The members `ids` as the household's history names them (ADR-0012 §6). */
export async function namesOf(tx: Transaction, ids: string[]): Promise<Map<string, string | null>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ id: members.id, name: shownName() })
    .from(members)
    .where(inArray(members.id, ids));
  return new Map(rows.map(({ id, name }) => [id, name]));
}

/**
 * Whether swap `status` still waits for an answer at `now`: nobody can answer it once the week of its
 * plan, up to `weekEnd`, is over (ADR-0002 §5, clarification).
 */
const isWaiting = (
  { status, weekEnd, timeZone }: { status: SwapStatus; weekEnd: string; timeZone: string },
  now: Temporal.Instant,
) => status === 'pending' && !weekHasBegun(Temporal.PlainDate.from(weekEnd), now, timeZone);

/** A swap as its notifications name it. */
interface SwapNames {
  /** Whether it could still be answered, or was: not once it closed, or its week is over. */
  applies: boolean;
  /** Whether it was accepted or declined. */
  answered: boolean;
  proposer: string | null;
  /** The member it was proposed to. */
  to: string;
  answerer: string | null;
  give: TaskName;
  take: TaskName | null;
}

/** The swaps `ids`: who proposed and who answered each, and the tasks given and taken. */
async function swapsOf(
  tx: Transaction,
  ids: string[],
  now: Temporal.Instant,
): Promise<Map<string, SwapNames>> {
  if (ids.length === 0) return new Map();
  const proposer = alias(members, 'proposer');
  const answerer = alias(members, 'answerer');
  const given = alias(assignments, 'given');
  const givenOccurrence = alias(occurrences, 'given_occurrence');
  const givenTask = alias(tasks, 'given_task');
  const taken = alias(assignments, 'taken');
  const takenOccurrence = alias(occurrences, 'taken_occurrence');
  const takenTask = alias(tasks, 'taken_task');
  const rows = await tx
    .select({
      id: swaps.id,
      status: swaps.status,
      weekEnd: plans.weekEnd,
      timeZone: households.timeZone,
      proposer: shownName(proposer),
      to: swaps.toMember,
      answerer: shownName(answerer),
      give: { id: givenTask.id, name: givenTask.name, template: givenTask.template },
      take: { id: takenTask.id, name: takenTask.name, template: takenTask.template },
    })
    .from(swaps)
    .innerJoin(proposer, eq(proposer.id, swaps.fromMember))
    .innerJoin(answerer, eq(answerer.id, swaps.toMember))
    .innerJoin(given, eq(given.id, swaps.give))
    .innerJoin(plans, eq(plans.id, given.planId))
    .innerJoin(households, eq(households.id, swaps.householdId))
    .innerJoin(givenOccurrence, eq(givenOccurrence.id, given.occurrenceId))
    .innerJoin(givenTask, eq(givenTask.id, givenOccurrence.taskId))
    .leftJoin(taken, eq(taken.id, swaps.take))
    .leftJoin(takenOccurrence, eq(takenOccurrence.id, taken.occurrenceId))
    .leftJoin(takenTask, eq(takenTask.id, takenOccurrence.taskId))
    .where(inArray(swaps.id, ids));
  return new Map(
    rows.map((row) => {
      const answered = row.status === 'accepted' || row.status === 'declined';
      return [
        row.id,
        {
          applies: isWaiting(row, now) || answered,
          answered,
          proposer: row.proposer,
          to: row.to,
          answerer: row.answerer,
          give: taskNameOf(row.give),
          take: row.take && taskNameOf(row.take),
        },
      ];
    }),
  );
}

/**
 * Whether member `reader` is the one a swap proposed to `to` asks on `today`: `to` themselves, or a
 * head or their guardian while they have no account (ADR-0047).
 */
async function answersFor(tx: Transaction, reader: string, to: string, today: Temporal.PlainDate) {
  if (reader === to) return true;
  const [asked] = await tx
    .select({ account: members.accountId })
    .from(members)
    .where(eq(members.id, to));
  if (asked?.account !== null) return false;
  const [head] = await tx
    .select({ id: members.id })
    .from(members)
    .where(and(eq(members.id, reader), eq(members.role, 'head')));
  return head !== undefined || (await childrenAnsweredFor(tx, reader, today)).has(to);
}

/**
 * The notifications of `rows` that ask what can no longer be answered, whose push or e-mail line is
 * dropped, as a reminder's is once its task is done or its window closed (ADR-0014 §4,
 * clarification): a swap offer that has closed since, answered or no longer applying for whatever
 * reason, in which a leave overnight would otherwise show (ADR-0018 §8), or whose week is over at
 * `now` (ADR-0002 §5, clarification), or that was proposed to someone without an account for whom its
 * reader can't answer any more (ADR-0047 §2); and a naming as head that its member has since taken on or
 * declined, or left; a proposal as head that is no longer open; the household's deletion once it was
 * cancelled, or its reader agreed; and what children did, once nothing it told of still waits for
 * approval (ADR-0006 §4). The list keeps them, and an offer says it no longer applies when opened
 * (§2, clarification).
 */
export async function closedQuestions(
  tx: Transaction,
  rows: readonly {
    id: string;
    kind: NotificationKind;
    swapId: string | null;
    memberId: string;
    at: Date;
  }[],
  now: Temporal.Instant,
): Promise<Set<string>> {
  const closed = new Set<string>();
  const offers = rows.flatMap(({ id, kind, swapId, memberId }) =>
    kind === 'swap.proposed' && swapId !== null ? [{ id, swapId, memberId }] : [],
  );
  if (offers.length > 0) {
    const offered = await tx
      .select({
        id: swaps.id,
        to: swaps.toMember,
        status: swaps.status,
        weekEnd: plans.weekEnd,
        timeZone: households.timeZone,
      })
      .from(swaps)
      .innerJoin(assignments, eq(assignments.id, swaps.give))
      .innerJoin(plans, eq(plans.id, assignments.planId))
      .innerJoin(households, eq(households.id, swaps.householdId))
      .where(
        inArray(
          swaps.id,
          offers.map(({ swapId }) => swapId),
        ),
      );
    const waiting = new Map(
      offered.filter((swap) => isWaiting(swap, now)).map((swap) => [swap.id, swap]),
    );
    for (const { id, swapId, memberId } of offers) {
      const swap = waiting.get(swapId);
      const today = swap && householdDate(now, swap.timeZone);
      if (!today || !(await answersFor(tx, memberId, swap.to, today))) closed.add(id);
    }
  }
  const namings = rows.filter(({ kind }) => kind === 'head.named');
  if (namings.length > 0) {
    // Answering, as leaving, clears it.
    const asked = await tx
      .select({ id: members.id })
      .from(members)
      .where(
        and(
          inArray(
            members.id,
            namings.map(({ memberId }) => memberId),
          ),
          eq(members.namedHead, true),
        ),
      );
    const ids = new Set(asked.map(({ id }) => id));
    for (const { id, memberId } of namings) if (!ids.has(memberId)) closed.add(id);
  }
  const proposals = rows.filter(({ kind }) => kind === 'head.proposed');
  if (proposals.length > 0) {
    const open = await tx.select({ member: headProposals.memberId }).from(headProposals);
    const asked = new Set(open.map(({ member }) => member));
    for (const { id, memberId } of proposals) if (!asked.has(memberId)) closed.add(id);
  }
  const deletions = rows.filter(({ kind }) => kind === 'deletion.started');
  if (deletions.length > 0) {
    const waitsFor = await headsToAgree(tx);
    for (const { id, memberId } of deletions) if (!waitsFor.has(memberId)) closed.add(id);
  }
  const waiting = rows.filter(({ kind }) => kind === 'completion.waiting');
  if (waiting.length > 0) {
    const pending = await tx
      .select({ at: completions.at })
      .from(completionCredits)
      .innerJoin(completions, eq(completions.id, completionCredits.completionId))
      .where(eq(completionCredits.approval, 'pending'));
    const instant = (date: Date) => Temporal.Instant.fromEpochMilliseconds(date.getTime());
    // What was done before or after its hour has a notification of its own.
    for (const { id, at } of waiting) {
      const told = pending.some((done) =>
        joinsGathering('completion.waiting', instant(at), instant(done.at)),
      );
      if (!told) closed.add(id);
    }
  }
  return closed;
}

/** The tasks of the occurrences `ids`, by those, each with when its own window closes. */
async function remindedTasks(tx: Transaction, ids: string[]) {
  if (ids.length === 0) return new Map<string, RemindedTask<Temporal.PlainDateTime>>();
  const rows = await tx
    .select({
      id: occurrences.id,
      name: tasks.name,
      template: tasks.template,
      end: occurrences.windowEnd,
      timeZone: households.timeZone,
    })
    .from(occurrences)
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .innerJoin(households, eq(households.id, occurrences.householdId))
    .where(inArray(occurrences.id, ids));
  return new Map(
    rows.map(({ id, end, timeZone, ...task }) => {
      const at = Temporal.Instant.fromEpochMilliseconds(end.getTime());
      return [
        id,
        { ...taskNameOf(task), until: at.toZonedDateTimeISO(timeZone).toPlainDateTime() },
      ];
    }),
  );
}

/** Each of `rows` with what it is about at `now`, in the same order. */
export async function aboutEach<Row extends Stored>(
  tx: Transaction,
  rows: readonly Row[],
  now: Temporal.Instant,
): Promise<(Row & { about: NotificationAbout })[]> {
  const swapIds = rows.flatMap(({ swapId }) => (swapId === null ? [] : [swapId]));
  const swapOf = await swapsOf(tx, [...new Set(swapIds)], now);
  const subjects = rows.flatMap(({ subjectId }) => (subjectId === null ? [] : [subjectId]));
  const nameOf = await namesOf(tx, [...new Set(subjects)]);
  const named = rows.flatMap(({ kind, reminded }) =>
    kind === 'reminder.due' ? (reminded ?? []) : [],
  );
  const taskOf = await remindedTasks(tx, [...new Set(named)]);
  const alone =
    rows.some(({ kind }) => kind === 'plan.published') && (await onlyMemberOf(tx)) !== undefined;
  return rows.map((row) => {
    const { kind } = row;
    switch (kind) {
      case 'plan.drafted':
        return { ...row, about: { kind, week: daysOf(row) } };
      case 'plan.published':
        return { ...row, about: { kind, week: daysOf(row), ...(alone && { alone }) } };
      case 'plan.changed':
        return { ...row, about: { kind, week: daysOf(row), count: row.changed?.length ?? 0 } };
      case 'membership.ended':
      case 'guardianship.ended':
      case 'member.came-of-age': {
        // Their profile is gone if they had nothing to keep, as the history has it (ADR-0012 §6).
        const member = row.subjectId === null ? null : (nameOf.get(row.subjectId) ?? null);
        return { ...row, about: { kind, member } };
      }
      case 'head.named':
      case 'head.proposed':
      case 'deletion.started':
      case 'deletion.restored':
      case 'completion.waiting':
        return { ...row, about: { kind } };
      case 'daily.overview':
        return {
          ...row,
          about: {
            kind,
            count: row.reminded?.length ?? 0,
            later: row.later && { ...row.later, by: Temporal.PlainDate.from(row.later.by) },
          },
        };
      case 'reminder.due': {
        const named = (row.reminded ?? []).flatMap((id) => taskOf.get(id) ?? []);
        if (row.subjectId === null) return { ...row, about: { kind, tasks: named } };
        const member = nameOf.get(row.subjectId) ?? null;
        return { ...row, about: { kind, member, tasks: named } };
      }
      case 'swap.proposed':
      case 'swap.accepted':
      case 'swap.declined':
      case 'swap.closed': {
        const swap = row.swapId === null ? undefined : swapOf.get(row.swapId);
        if (!swap) throw new Error('A swap’s notification without its swap.');
        const week = daysOf(row);
        if (kind === 'swap.closed') return { ...row, about: { kind, week, give: swap.give } };
        // The member on the other side: who proposed it, or who answered it.
        const member = kind === 'swap.proposed' ? swap.proposer : swap.answerer;
        const names = { week, member, give: swap.give, take: swap.take };
        if (kind === 'swap.proposed') {
          const { applies, answerer } = swap;
          if (swap.to === row.memberId) return { ...row, about: { kind, ...names, applies } };
          // Several may be told in their place, so another may have answered (ADR-0047 §2).
          const answered = swap.answered ? { answered: true as const } : {};
          return { ...row, about: { kind, ...names, applies, to: answerer, ...answered } };
        }
        return { ...row, about: { kind, ...names } };
      }
    }
  });
}
