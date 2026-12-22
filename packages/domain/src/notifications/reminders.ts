import { householdDate } from '../households/date';
import type { AwayPeriod } from '../schedules/since-last-done';
import type { QuietHours } from './preferences';
import { isTooLate, pushTime, reminderTime } from './timing';

/** How long before a window closes its second reminder comes (ADR-0014 §2, §4, clarification). */
const beforeClosing = Temporal.Duration.from({ hours: 1 });

/** How far apart a member's reminders may be due to come as one (ADR-0014 §4, clarification). */
const together = Temporal.Duration.from({ minutes: 5 });

/** Which of an occurrence's reminders: as its window opens, or before it closes. */
export type ReminderKind = 'start' | 'nudge';

/** A fixed task's occurrence in a published plan, as its reminders see it. */
export interface RemindedOccurrence {
  id: string;
  /** Its own window (ADR-0004 §4). */
  start: Temporal.Instant;
  end: Temporal.Instant;
  /** Neither done nor skipped. */
  isOpen: boolean;
  /** Whoever has it now, if anyone. */
  member: string | null;
  /** Its reminders that `dueReminders` settled before, so none comes twice (ADR-0014 §7). */
  settled: readonly ReminderKind[];
}

/** A member with an account, whom reminders can go to. */
export interface RemindedMember {
  id: string;
  quiet: QuietHours;
  /** When the "I can't today" they are in ends (ADR-0005 §3), if they are in one. */
  cannotUntil: Temporal.Instant | null;
}

/** What a household's reminders depend on. */
export interface HouseholdReminders {
  timeZone: string;
  awayPeriods: readonly AwayPeriod[];
  /** Those with an account; a reminder for anyone else never comes. */
  members: readonly RemindedMember[];
  occurrences: readonly RemindedOccurrence[];
}

/** One notification of reminders: to whom, and the occurrences it names, each once. */
interface ReminderNotification {
  member: string;
  occurrences: string[];
}

/** What to do about the reminders due at a moment. */
interface DueReminders {
  notifications: ReminderNotification[];
  /**
   * The reminders decided now, in a notification or as none comes: each is decided once, so
   * someone given the occurrence later doesn't get one that fell due before.
   */
  settled: { occurrence: string; kind: ReminderKind }[];
}

/** A reminder still to be decided, with when it is due. */
interface Upcoming {
  occurrence: RemindedOccurrence;
  kind: ReminderKind;
  at: Temporal.Instant;
}

const isAfter = (a: Temporal.Instant, b: Temporal.Instant) => Temporal.Instant.compare(a, b) > 0;
const later = (a: Temporal.Instant, b: Temporal.Instant) => (isAfter(a, b) ? a : b);

/**
 * The reminders of `occurrence` still to be decided, with when each is due (ADR-0014 §4,
 * clarification): as its window opens, and 1 hour before it closes if it is open longer than that,
 * each before the quiet hours of whoever has it if it falls in them.
 */
function upcoming(
  occurrence: RemindedOccurrence,
  { members, timeZone }: HouseholdReminders,
): Upcoming[] {
  const quiet = members.find(({ id }) => id === occurrence.member)?.quiet;
  const nudge = occurrence.end.subtract(beforeClosing);
  const times: [ReminderKind, Temporal.Instant][] = [['start', occurrence.start]];
  if (isAfter(nudge, occurrence.start)) times.push(['nudge', nudge]);
  return times
    .filter(([kind]) => !occurrence.settled.includes(kind))
    .map(([kind, time]) => ({
      occurrence,
      kind,
      at: quiet ? reminderTime(time, quiet, timeZone) : time,
    }));
}

/**
 * Whether `member` may be reminded of `occurrence` at `at` (ADR-0014 §4, clarification): it is
 * open and theirs, its window hasn't closed, and the household isn't away (ADR-0005 §5).
 */
function mayRemind(
  occurrence: RemindedOccurrence,
  member: string,
  { awayPeriods, timeZone }: HouseholdReminders,
  at: Temporal.Instant,
): boolean {
  const day = householdDate(at, timeZone);
  const isAway = awayPeriods.some(
    ({ from, to }) =>
      Temporal.PlainDate.compare(from, day) <= 0 && Temporal.PlainDate.compare(day, to) <= 0,
  );
  return (
    occurrence.isOpen && occurrence.member === member && isAfter(occurrence.end, at) && !isAway
  );
}

/**
 * The household's reminders due at `now`, each decided once (ADR-0014 §4, §7, clarifications): one
 * notification for each member with any, which takes along those due within the next 5 minutes. One
 * that fell due earlier, before its plan was published or while the worker was down, counts as due
 * now. None comes for an occurrence nobody with an account has, or that `mayRemind` refuses.
 */
export function dueReminders(household: HouseholdReminders, now: Temporal.Instant): DueReminders {
  const pending = household.occurrences
    .flatMap((occurrence) => upcoming(occurrence, household))
    .filter(({ at }) => !isAfter(at, now.add(together)))
    .toSorted((a, b) => Temporal.Instant.compare(a.at, b.at));
  const isDue = ({ at }: Upcoming) => !isAfter(at, now);
  const settled = new Set(pending.filter(isDue));
  const notifications: ReminderNotification[] = [];
  for (const { id } of household.members) {
    const theirs = pending.filter(({ occurrence }) => mayRemind(occurrence, id, household, now));
    if (!theirs.some(isDue)) continue;
    for (const reminder of theirs) settled.add(reminder);
    notifications.push({
      member: id,
      occurrences: [...new Set(theirs.map(({ occurrence }) => occurrence.id))],
    });
  }
  return {
    notifications,
    settled: Array.from(settled, ({ occurrence, kind }) => ({ occurrence: occurrence.id, kind })),
  };
}

/** A notification of reminders whose push hasn't gone out. */
interface PendingReminder {
  notifiedAt: Temporal.Instant;
  occurrences: readonly string[];
}

/** When a push may go out, and the occurrences it is still about then. */
interface ReminderPush {
  at: Temporal.Instant;
  occurrences: string[];
}

/**
 * When the push of `reminder`, tried at `now`, may go out, and what it is still about then, as far
 * as is known now (ADR-0014 §4, clarification): once the member can again and outside their quiet
 * hours, for the occurrences they may still be reminded of. Without any, or a day after its
 * notification, it isn't sent. One to go out later is decided again then, or when the member can
 * after all, as either may change what it is about.
 */
export function reminderPush(
  reminder: PendingReminder,
  member: RemindedMember,
  household: HouseholdReminders,
  now: Temporal.Instant,
): ReminderPush {
  const can = member.cannotUntil ? later(member.cannotUntil, now) : now;
  const at = pushTime(can, member.quiet, household.timeZone);
  if (isTooLate(reminder.notifiedAt, at)) return { at, occurrences: [] };
  const named = new Set(reminder.occurrences);
  return {
    at,
    occurrences: household.occurrences
      .filter(({ id }) => named.has(id))
      .filter((occurrence) => mayRemind(occurrence, member.id, household, at))
      .map(({ id }) => id),
  };
}

/**
 * When each push of reminders still to come to `member` from the household goes out, as far as is
 * known at `now`: those of the `pending` notifications, and those of reminders not yet due. The
 * day's other pushes leave room for them, as `underCeiling` decides (ADR-0014 §4, clarification).
 */
export function reminderPushTimes(
  household: HouseholdReminders,
  member: RemindedMember,
  pending: readonly PendingReminder[],
  now: Temporal.Instant,
): Temporal.Instant[] {
  const planned: { notifiedAt: Temporal.Instant; occurrences: string[] }[] = [];
  const reminders = household.occurrences
    .flatMap((occurrence) => upcoming(occurrence, household))
    .map(({ occurrence, at }) => ({ occurrence, at: later(at, now) }))
    .filter(({ occurrence, at }) => mayRemind(occurrence, member.id, household, at))
    .toSorted((a, b) => Temporal.Instant.compare(a.at, b.at));
  for (const { occurrence, at } of reminders) {
    const last = planned.at(-1);
    if (last && !isAfter(at, last.notifiedAt.add(together))) last.occurrences.push(occurrence.id);
    else planned.push({ notifiedAt: at, occurrences: [occurrence.id] });
  }
  return [...pending, ...planned]
    .map((reminder) => reminderPush(reminder, member, household, later(reminder.notifiedAt, now)))
    .filter(({ occurrences }) => occurrences.length > 0)
    .map(({ at }) => at);
}
