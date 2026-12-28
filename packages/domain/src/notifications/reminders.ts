import { householdDate } from '../households/date';
import type { Role } from '../permissions/household';
import { isAway, type AwayPeriod } from '../schedules/since-last-done';
import type { QuietHours } from './preferences';
import { isTooLate, pushTime, reminderTime } from './timing';

/** How long before a window closes its second reminder comes (ADR-0014 §2, §4, clarification). */
const beforeClosing = Temporal.Duration.from({ hours: 1 });

/** How far apart a member's reminders may be due to come as one (ADR-0014 §4, clarification). */
const together = Temporal.Duration.from({ minutes: 5 });

/**
 * How long after a reminder is due its notification may come and its push still count as due then:
 * the worker looks for reminders once a minute (ADR-0014 §4, clarification).
 */
const untilNoticed = Temporal.Duration.from({ minutes: 2 });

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
  /** When their last "I can't today" ends, or ended (ADR-0005 §3), if they had one. */
  cannotUntil: Temporal.Instant | null;
}

/** A member without an account, whose reminders go to others (ADR-0014 §2, clarification). */
interface RemindedThrough {
  id: string;
  /** Who gets them: `remindedInstead`. */
  to: readonly string[];
  /** When the member's own last "I can't today", said for them, ends or ended, if any. */
  cannotUntil: Temporal.Instant | null;
}

/**
 * Who gets the reminders of a member without an account (ADR-0014 §2, clarification): their
 * `guardians` in the household who have an account, or its heads who do if there are none. A
 * suspended account counts as one: nothing is sent to it, and nobody else notices.
 */
export function remindedInstead(
  members: readonly { id: string; role: Role; hasAccount: boolean }[],
  guardians: ReadonlySet<string>,
): string[] {
  const reachable = members.filter(({ hasAccount }) => hasAccount);
  const theirs = reachable.filter(({ id }) => guardians.has(id));
  return (theirs.length > 0 ? theirs : reachable.filter(({ role }) => role === 'head')).map(
    ({ id }) => id,
  );
}

/** What a household's reminders depend on. */
export interface HouseholdReminders {
  timeZone: string;
  awayPeriods: readonly AwayPeriod[];
  /** Those with an account, whom reminders can go to. */
  members: readonly RemindedMember[];
  /** Those without one who have an occurrence. */
  through: readonly RemindedThrough[];
  /**
   * Those of every published plan whose window hasn't closed, next week's included: quiet hours can
   * move a reminder up to a day before its window opens, such as Monday's 05:00 to Sunday evening.
   */
  occurrences: readonly RemindedOccurrence[];
}

/**
 * One notification of reminders: to whom, the member without an account whose tasks they are unless
 * they are the reader's own, and the occurrences it names, each once.
 */
interface ReminderNotification {
  member: string;
  of?: string;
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
  /** When it would be due without anyone's quiet hours. */
  time: Temporal.Instant;
  at: Temporal.Instant;
}

const isAfter = (a: Temporal.Instant, b: Temporal.Instant) => Temporal.Instant.compare(a, b) > 0;
const later = (a: Temporal.Instant, b: Temporal.Instant) => (isAfter(a, b) ? a : b);

/** Those who get the reminders of member `of`: that member, or others for one without an account. */
function remindedOf(of: string | null, { members, through }: HouseholdReminders): RemindedMember[] {
  const to = through.find(({ id }) => id === of)?.to ?? [of];
  return members.filter(({ id }) => to.includes(id));
}

/** Whose reminders member `member` gets: their own, and those of others that go to them. */
const remindersFor = (member: string, { through }: HouseholdReminders): string[] => [
  member,
  ...through.filter(({ to }) => to.includes(member)).map(({ id }) => id),
];

/**
 * When both `reminded` and `of`, whose tasks they are reminded of, can again after "I can't today",
 * if either couldn't.
 */
function canFrom(
  reminded: RemindedMember,
  of: string,
  { through }: HouseholdReminders,
): Temporal.Instant | null {
  const theirs = through.find(({ id }) => id === of)?.cannotUntil ?? null;
  const own = reminded.cannotUntil;
  return own && theirs ? later(own, theirs) : (own ?? theirs);
}

/**
 * The reminders of `occurrence` still to be decided, with when each is due (ADR-0014 §4,
 * clarification): as its window opens, and 1 hour before it closes if it is open longer than that,
 * each before the quiet hours of whoever gets it if it falls in them. It is due to all who get it at
 * once, so before the first of their quiet hours (§2, clarification).
 */
function upcoming(occurrence: RemindedOccurrence, household: HouseholdReminders): Upcoming[] {
  const quiet = remindedOf(occurrence.member, household).map((reminded) => reminded.quiet);
  return timesOf(occurrence, quiet, household.timeZone).filter(
    ({ kind }) => !occurrence.settled.includes(kind),
  );
}

/** The reminders of `occurrence`, decided or not, with when each is due around all of `quiet`. */
function timesOf(
  occurrence: RemindedOccurrence,
  quiet: readonly QuietHours[],
  timeZone: string,
): Upcoming[] {
  const nudge = occurrence.end.subtract(beforeClosing);
  const times: [ReminderKind, Temporal.Instant][] = [['start', occurrence.start]];
  if (isAfter(nudge, occurrence.start)) times.push(['nudge', nudge]);
  return times.map(([kind, time]) => ({
    occurrence,
    kind,
    time,
    at: quiet
      .map((hours) => reminderTime(time, hours, timeZone))
      .reduce((first, at) => (isAfter(first, at) ? at : first), time),
  }));
}

/**
 * Whether a reminder of `member`'s `occurrence` may come at `at` (ADR-0014 §4, clarification): it is
 * open and still theirs, its window hasn't closed, and the household isn't away (ADR-0005 §5).
 */
function mayRemind(
  occurrence: RemindedOccurrence,
  member: string,
  { awayPeriods, timeZone }: HouseholdReminders,
  at: Temporal.Instant,
): boolean {
  return (
    occurrence.isOpen &&
    occurrence.member === member &&
    isAfter(occurrence.end, at) &&
    !isAway(householdDate(at, timeZone), awayPeriods)
  );
}

/**
 * The household's reminders due at `now`, each decided once (ADR-0014 §4, §7, clarifications): one
 * notification for each member with any, which takes along those due within the next 5 minutes, or
 * one for each who gets them instead (§2, clarification). One that fell due earlier, before its plan
 * was published or while the worker was down, counts as due now. None comes for an occurrence nobody
 * has, or that `mayRemind` refuses.
 */
export function dueReminders(household: HouseholdReminders, now: Temporal.Instant): DueReminders {
  const pending = household.occurrences
    .flatMap((occurrence) => upcoming(occurrence, household))
    .filter(({ at }) => !isAfter(at, now.add(together)))
    .toSorted((a, b) => Temporal.Instant.compare(a.at, b.at));
  const isDue = ({ at }: Upcoming) => !isAfter(at, now);
  const settled = new Set(pending.filter(isDue));
  const notifications: ReminderNotification[] = [];
  for (const { id } of [...household.members, ...household.through]) {
    const theirs = pending.filter(({ occurrence }) => mayRemind(occurrence, id, household, now));
    if (!theirs.some(isDue)) continue;
    for (const reminder of theirs) settled.add(reminder);
    const occurrences = [...new Set(theirs.map(({ occurrence }) => occurrence.id))];
    for (const reminded of remindedOf(id, household)) {
      notifications.push({
        member: reminded.id,
        ...(reminded.id === id ? {} : { of: id }),
        occurrences,
      });
    }
  }
  return {
    notifications,
    settled: Array.from(settled, ({ occurrence, kind }) => ({ occurrence: occurrence.id, kind })),
  };
}

/**
 * The reminders of open occurrences due by `now` only because of the quiet hours of whoever has
 * the occurrence, their own time still to come. Settled as work changes hands without notice, they
 * don't come at that moment (ADR-0014 §2, clarification).
 */
export function earlyReminders(
  household: HouseholdReminders,
  now: Temporal.Instant,
): DueReminders['settled'] {
  return household.occurrences
    .filter(({ isOpen }) => isOpen)
    .flatMap((occurrence) => upcoming(occurrence, household))
    .filter(({ time, at }) => !isAfter(at, now) && isAfter(time, now))
    .map(({ occurrence, kind }) => ({ occurrence: occurrence.id, kind }));
}

/** The occurrences whose reminders go to `member`: theirs, and others' whose reminders they get. */
export function remindedOccurrences(
  household: HouseholdReminders,
  member: string,
): RemindedOccurrence[] {
  const whose = remindersFor(member, household);
  return household.occurrences.filter((o) => o.member !== null && whose.includes(o.member));
}

/**
 * The occurrences the morning e-mail lists for the member with ID `member` when it is made at `now`
 * (ADR-0014 §5, clarification), soonest first: those they get reminders of, theirs or for others,
 * whose first reminder is due before the `next` one comes, if it may come then, or now if it was due
 * already. None is listed that would come while they, or whoever has it, can't (ADR-0005 §3), as its
 * push waits then: the first e-mail after that lists it, if it is still to do.
 */
export function listedInMorning(
  household: HouseholdReminders,
  member: string,
  { now, next }: { now: Temporal.Instant; next: Temporal.Instant },
): RemindedOccurrence[] {
  const listed = household.members.find(({ id }) => id === member);
  if (!listed) return [];
  return remindedOccurrences(household, member)
    .filter((occurrence) => {
      const of = occurrence.member;
      if (of === null) return false;
      const due = reminderTime(occurrence.start, listed.quiet, household.timeZone);
      const comes = later(due, now);
      const cannotUntil = canFrom(listed, of, household);
      const can = cannotUntil === null || !isAfter(cannotUntil, comes);
      return isAfter(next, due) && can && mayRemind(occurrence, of, household, comes);
    })
    .toSorted((a, b) => Temporal.Instant.compare(a.start, b.start));
}

/** A notification of reminders whose push hasn't gone out. */
interface PendingReminder {
  notifiedAt: Temporal.Instant;
  /** The member without an account whose tasks they are, unless they are the reader's own. */
  of?: string | null;
  occurrences: readonly string[];
}

/**
 * What to do about a push now: send it, about the occurrences it is still about; decide it again at
 * `until`, or sooner if the member can after all; or never send it.
 */
export type ReminderPush =
  | { kind: 'send'; occurrences: string[] }
  | { kind: 'wait'; until: Temporal.Instant }
  | { kind: 'drop' };

/**
 * When the push of `reminder` was due (ADR-0014 §4, clarification): when the reminder itself was, if
 * the worker noticed it less than 2 minutes later. One noticed 2 minutes late or more counts as due
 * when it was noticed, as its notification was made. Never before the member could again.
 */
function dueAt(
  { notifiedAt, of, occurrences }: PendingReminder,
  reminded: RemindedMember,
  household: HouseholdReminders,
): Temporal.Instant {
  const cannotUntil = canFrom(reminded, of ?? reminded.id, household);
  const due = household.occurrences
    .filter(({ id }) => occurrences.includes(id))
    .flatMap((occurrence) => timesOf(occurrence, [reminded.quiet], household.timeZone))
    .map(({ at }) => at)
    .filter((at) => !isAfter(at, notifiedAt) && isAfter(at.add(untilNoticed), notifiedAt))
    .reduce((first, at) => (isAfter(first, at) ? at : first), notifiedAt);
  return cannotUntil ? later(cannotUntil, due) : due;
}

/**
 * When the push of `reminder`, tried at `now`, can go out, as far as is known then, and what it is
 * still about by that time (ADR-0014 §4, clarifications): once the member and whoever has the tasks
 * can again (`canFrom`) and outside the member's quiet hours, or just into them if it was due before, for the occurrences they may still be
 * reminded of, in the notification's order. It is about none a day after its notification.
 */
function foreseen(
  reminder: PendingReminder,
  member: RemindedMember,
  household: HouseholdReminders,
  now: Temporal.Instant,
): { at: Temporal.Instant; occurrences: string[] } {
  const of = reminder.of ?? member.id;
  const cannotUntil = canFrom(member, of, household);
  const can = cannotUntil ? later(cannotUntil, now) : now;
  const due = dueAt(reminder, member, household);
  const at = pushTime(can, member.quiet, household.timeZone, due);
  if (isTooLate(reminder.notifiedAt, at)) return { at, occurrences: [] };
  return {
    at,
    occurrences: reminder.occurrences.filter((named) =>
      household.occurrences.some(
        (occurrence) => occurrence.id === named && mayRemind(occurrence, of, household, at),
      ),
    ),
  };
}

/**
 * What to do at `now` about the push of `reminder` to the member with ID `member` (ADR-0014 §4,
 * clarifications). It waits while they can't and in their quiet hours, unless it was due before
 * those began and they began less than 10 minutes ago (`pushTime`), even if it would have nothing
 * left to say by then, as "I can after all" may come first. It is dropped once it has nothing left
 * to say, a day after its notification, or when they no longer have an account in the household or
 * no longer get the reminders of whoever has the tasks (§2, clarification).
 * The daily ceiling is `underCeiling`'s.
 */
export function reminderPush(
  reminder: PendingReminder,
  member: string,
  household: HouseholdReminders,
  now: Temporal.Instant,
): ReminderPush {
  const reminded = household.members.find(({ id }) => id === member);
  if (!reminded || !remindersFor(member, household).includes(reminder.of ?? member))
    return { kind: 'drop' };
  const { at, occurrences } = foreseen(reminder, reminded, household, now);
  if (isAfter(at, now)) return { kind: 'wait', until: at };
  return occurrences.length > 0 ? { kind: 'send', occurrences } : { kind: 'drop' };
}

/**
 * When each push of reminders still to come from the household to the member with ID `member` goes
 * out, as far as is known at `now`: those of their `pending` notifications, and those of reminders
 * not yet due. `underCeiling` keeps room for them among the day's other pushes (ADR-0014 §4,
 * clarification), so the caller joins those of each of the account's households, and asks only
 * for a member whose reminders are pushed: one who gets them by e-mail or in the app has none.
 */
export function reminderPushTimes(
  household: HouseholdReminders,
  member: string,
  pending: readonly PendingReminder[],
  now: Temporal.Instant,
): Temporal.Instant[] {
  const reminded = household.members.find(({ id }) => id === member);
  if (!reminded) return [];
  const whose = remindersFor(member, household);
  const planned = whose.flatMap((of) => plannedOf(household, of, now));
  return [...pending.filter(({ of }) => whose.includes(of ?? member)), ...planned]
    .map((reminder) => foreseen(reminder, reminded, household, later(reminder.notifiedAt, now)))
    .filter(({ occurrences }) => occurrences.length > 0)
    .map(({ at }) => at);
}

/** The notifications of `of`'s reminders not yet due, as far as is known at `now`. */
function plannedOf(household: HouseholdReminders, of: string, now: Temporal.Instant) {
  const planned: { notifiedAt: Temporal.Instant; of: string; occurrences: string[] }[] = [];
  const reminders = household.occurrences
    .flatMap((occurrence) => upcoming(occurrence, household))
    .map(({ occurrence, at }) => ({ occurrence, at: later(at, now) }))
    .filter(({ occurrence, at }) => mayRemind(occurrence, of, household, at))
    .toSorted((a, b) => Temporal.Instant.compare(a.at, b.at));
  for (const { occurrence, at } of reminders) {
    const last = planned.at(-1);
    if (last && !isAfter(at, last.notifiedAt.add(together))) last.occurrences.push(occurrence.id);
    else planned.push({ notifiedAt: at, of, occurrences: [occurrence.id] });
  }
  return planned;
}
