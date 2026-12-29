import {
  categoryOf,
  isChosen,
  type ChannelChoice,
  type NotificationCategory,
  type QuietHours,
} from './preferences';
import type { NotificationKind } from './recipients';

/**
 * The most pushes and same-day e-mails an account gets in a day, across its households (ADR-0014
 * §4–§5).
 */
const dailyPushes = 5;

/** How long after its notification a push may still go out (ADR-0014 §4, clarification). */
const pushWindow = Temporal.Duration.from({ hours: 24 });

/** How long into quiet hours a reminder due before them may still go (ADR-0014 §4, clarification). */
const intoQuietHours = Temporal.Duration.from({ minutes: 10 });

/**
 * The kinds that gather what happens into one notification, and for how long: changes to a member's
 * plan (ADR-0014 §4, clarification), and what children did that waits for approval, "batched hourly"
 * (§2).
 */
const gathering = {
  'plan.changed': Temporal.Duration.from({ minutes: 5 }),
  'completion.waiting': Temporal.Duration.from({ hours: 1 }),
} satisfies Partial<Record<NotificationKind, Temporal.Duration>>;
type GatheringKind = keyof typeof gathering;

const isGathering = (kind: NotificationKind): kind is GatheringKind =>
  Object.hasOwn(gathering, kind);

/**
 * The categories whose pushes are e-mailed instead to a member without push, the rows marked
 * *Fallback* in the catalogue (ADR-0014 §2, §5).
 */
const fallsBack: Readonly<Record<NotificationCategory, boolean>> = {
  'plan.published': true,
  reminders: true,
  'daily-overview': true,
  'plan.changed': true,
  swaps: true,
  'plan.drafted': false,
  approvals: false,
  head: true,
  'came-of-age': false,
};

/** Whether `time` falls in `quiet`, from its start up to its end, across midnight too. */
function isQuiet(time: Temporal.PlainTime, { start, end }: QuietHours): boolean {
  const afterStart = Temporal.PlainTime.compare(time, start) >= 0;
  const beforeEnd = Temporal.PlainTime.compare(time, end) < 0;
  return Temporal.PlainTime.compare(start, end) < 0
    ? afterStart && beforeEnd
    : afterStart || beforeEnd;
}

/**
 * When a push tried at `at` may go out (ADR-0014 §4, clarifications): then, or when the quiet hours
 * it falls in end, read in `timeZone`, the zone of the household it comes from. A fixed-task
 * reminder's says when it was `due`: if that was before they began, it may still go out until 10
 * minutes after they begin. An end that a daylight-saving change skips comes as late as the clock
 * allows: 02:30 on the night clocks go from 02:00 to 03:00 is 03:30. In the hour clocks repeat, it
 * comes after `at`.
 */
export function pushTime(
  at: Temporal.Instant,
  quiet: QuietHours,
  timeZone: string,
  due = at,
): Temporal.Instant {
  const local = at.toZonedDateTimeISO(timeZone);
  const time = local.toPlainTime();
  if (!isQuiet(time, quiet)) return at;
  // Quiet hours began since then only if it was neither due in them nor over 10 minutes into them.
  const earliest = at.subtract(intoQuietHours);
  const since = Temporal.Instant.compare(due, earliest) > 0 ? due : earliest;
  if (!isQuiet(since.toZonedDateTimeISO(timeZone).toPlainTime(), quiet)) return at;
  // Quiet hours that pass midnight end the next day, if they began today.
  const endsTomorrow =
    Temporal.PlainTime.compare(quiet.start, quiet.end) > 0 &&
    Temporal.PlainTime.compare(time, quiet.start) >= 0;
  const day = endsTomorrow ? local.toPlainDate().add({ days: 1 }) : local.toPlainDate();
  const end = day.toPlainDateTime(quiet.end);
  const first = end.toZonedDateTime(timeZone).toInstant();
  if (Temporal.Instant.compare(first, at) > 0) return first;
  // In the hour clocks repeat when they go back, the end comes the second time round.
  return end.toZonedDateTime(timeZone, { disambiguation: 'later' }).toInstant();
}

/**
 * When the first reminder of a fixed task whose window opens at `start` is due (ADR-0014 §4,
 * clarification): then, or at the last minute before the quiet hours it opens in begin, read in
 * `timeZone`, the household's zone ("bin out tonight"). A beginning that a daylight-saving change
 * skips counts as an hour earlier, so the reminder still comes before the quiet hours do.
 */
export function reminderTime(
  start: Temporal.Instant,
  quiet: QuietHours,
  timeZone: string,
): Temporal.Instant {
  const local = start.toZonedDateTimeISO(timeZone);
  const time = local.toPlainTime();
  if (!isQuiet(time, quiet)) return start;
  // Before the time of day they begin at, it opens in those that began the day before.
  const beganYesterday = Temporal.PlainTime.compare(time, quiet.start) < 0;
  const day = beganYesterday ? local.toPlainDate().subtract({ days: 1 }) : local.toPlainDate();
  return day
    .toPlainDateTime(quiet.start)
    .toZonedDateTime(timeZone, { disambiguation: 'earlier' })
    .toInstant()
    .subtract({ minutes: 1 });
}

/**
 * When the morning e-mail with a notification made at `at` comes (ADR-0014 §5, clarification): the
 * first time the member's quiet hours end from then on, read in `timeZone`, the zone of the
 * household it comes from, so it never comes before a push would. Those ends are once a day, so
 * everything made since the last e-mail comes in the next. An end that a daylight-saving change
 * skips comes as late as the clock allows, as for a push.
 */
export function emailTime(
  at: Temporal.Instant,
  { end }: QuietHours,
  timeZone: string,
): Temporal.Instant {
  const day = at.toZonedDateTimeISO(timeZone).toPlainDate();
  const endOn = (date: Temporal.PlainDate, disambiguation: 'compatible' | 'later') =>
    date.toPlainDateTime(end).toZonedDateTime(timeZone, { disambiguation }).toInstant();
  // In the hour clocks repeat when they go back, the end may come round a second time.
  for (const disambiguation of ['compatible', 'later'] as const) {
    const today = endOn(day, disambiguation);
    if (Temporal.Instant.compare(today, at) >= 0) return today;
  }
  return endOn(day.add({ days: 1 }), 'compatible');
}

/**
 * The mornings around `now`, read in `timeZone`, the household's zone, for the day's reminders in
 * the morning e-mail (ADR-0014 §5, clarification): when today's e-mail comes, when tomorrow begins,
 * and when the next e-mail after today's comes.
 */
export function mornings(now: Temporal.Instant, quiet: QuietHours, timeZone: string) {
  const midnight = now.toZonedDateTimeISO(timeZone).startOfDay();
  const tomorrow = midnight.add({ days: 1 }).startOfDay().toInstant();
  return {
    today: emailTime(midnight.toInstant(), quiet, timeZone),
    tomorrow,
    next: emailTime(tomorrow, quiet, timeZone),
  };
}

/**
 * Whether one more push, or same-day e-mail, may go to an account at `at`, given when those before
 * it were `sent`: fewer than 5 since the day began in `timeZone`, the zone of the household it
 * comes from, whatever household they came from (ADR-0014 §4–§5, clarifications). A push that isn't
 * a fixed-task reminder's leaves room for the pushes of `reminders` still to go out that day, given
 * when they do, as `reminderPushTimes` gives them for each of the account's households (§4,
 * clarification): only reminders that are pushed to it, not those it gets by e-mail or in the app.
 */
export function underCeiling(
  sent: readonly Temporal.Instant[],
  at: Temporal.Instant,
  timeZone: string,
  reminders: readonly Temporal.Instant[] = [],
): boolean {
  const local = at.toZonedDateTimeISO(timeZone);
  const dayBegan = local.startOfDay().toInstant();
  const dayEnds = local.add({ days: 1 }).startOfDay().toInstant();
  const today = sent.filter(
    (time) =>
      Temporal.Instant.compare(time, dayBegan) >= 0 && Temporal.Instant.compare(time, at) <= 0,
  );
  const toCome = reminders.filter((time) => Temporal.Instant.compare(time, dayEnds) < 0);
  return today.length + toCome.length < dailyPushes;
}

/**
 * Whether a push for a notification made at `notifiedAt` is too late at `at`: a day on, it is
 * dropped, and its notification stays in the list (ADR-0014 §4, clarification). So is its place in
 * a morning e-mail (§5, clarification).
 */
export function isTooLate(notifiedAt: Temporal.Instant, at: Temporal.Instant): boolean {
  return Temporal.Instant.compare(at, notifiedAt.add(pushWindow)) >= 0;
}

/**
 * Whether a plan published at `publishedAt` has a summary for a member who chose them at `since`, at
 * `now` (ADR-0014 §2, clarification): only a plan published from then on, so the first comes with
 * the next one, and none a day after it was published, like the e-mail that tells of it.
 */
export const isSummarised = (
  publishedAt: Temporal.Instant,
  since: Temporal.Instant,
  now: Temporal.Instant,
): boolean => Temporal.Instant.compare(publishedAt, since) >= 0 && !isTooLate(publishedAt, now);

/**
 * When a notification of `kind`, first made at `first`, stops gathering more (ADR-0014 §2, §4,
 * clarifications): 5 minutes on for changes to a member's plan, an hour on for what waits for
 * approval. Its push and e-mail are due then.
 */
export function gatheredAt(kind: GatheringKind, first: Temporal.Instant): Temporal.Instant {
  return first.add(gathering[kind]);
}

/**
 * When a notification of `kind` made at `at` counts as made, for when its e-mail comes and how long
 * it may wait (ADR-0014 §4, §5, clarifications): one that gathers once it is done gathering, as its
 * push and e-mail are due then, so it never makes a second e-mail that morning; any other's at once.
 */
export function readyAt(kind: NotificationKind, at: Temporal.Instant): Temporal.Instant {
  return isGathering(kind) ? gatheredAt(kind, at) : at;
}

/** Whether what happens at `at` joins the notification of `kind` first made at `first`. */
export function joinsGathering(
  kind: GatheringKind,
  first: Temporal.Instant,
  at: Temporal.Instant,
): boolean {
  return (
    Temporal.Instant.compare(at, first) >= 0 &&
    Temporal.Instant.compare(at, gatheredAt(kind, first)) < 0
  );
}

/**
 * The assignments that changed for a member once those of `changed` change for them too, after
 * the `gathered` ones (ADR-0014 §4, clarification). Each change gives a member an assignment or
 * takes it off them, so a second change to one undoes the first: taken and given back, it comes to
 * nothing. An empty answer is a notification that comes to nothing.
 */
export function netChanges(gathered: Iterable<string>, changed: Iterable<string>): string[] {
  const net = new Set(gathered);
  for (const assignment of new Set(changed)) {
    if (!net.delete(assignment)) net.add(assignment);
  }
  return [...net];
}

/** What decides how a member gets a notification. */
export interface Reach {
  /** How the member gets its kind, as `choiceFor` says (ADR-0014 §3). */
  choice: ChannelChoice;
  /** Children get no chore e-mail (ADR-0014 §3, ADR-0012 §7). */
  child: boolean;
  /** Whether the account has a working push subscription (ADR-0014 §5). */
  hasPush: boolean;
  /** Whether the member left the e-mail fallback on (§5). */
  emailFallback: boolean;
}

/**
 * Whether a notification of `kind` is pushed to a member, e-mailed, both or neither, besides the
 * list in the app, which has it anyway (ADR-0014 §1, §3, §5): pushed if they chose push and have
 * it; e-mailed if they chose e-mail, or chose push without having it, for a row that falls back,
 * with the fallback on. Never e-mailed to a child.
 */
export function channelsFor(
  kind: NotificationKind,
  reach: Reach,
): { push: boolean; email: boolean } {
  const wantsPush = reach.choice === 'push' || reach.choice === 'push-and-email';
  const wantsEmail = reach.choice === 'email' || reach.choice === 'push-and-email';
  const fallback =
    wantsPush &&
    !reach.hasPush &&
    reach.emailFallback &&
    isChosen(kind) &&
    fallsBack[categoryOf(kind)];
  return { push: wantsPush && reach.hasPush, email: !reach.child && (wantsEmail || fallback) };
}
