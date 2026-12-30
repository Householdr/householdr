import {
  keptTaskDays,
  keptTasks,
  sendTicked,
  type KeptHousehold,
  type KeptTask,
  type Sent,
} from '@householdr/application';
import type { Session } from '@householdr/auth';
import type { RequestEvent } from '@sveltejs/kit';
import { formattingLocale, listOf, momentsBetween, nearDays, timeOf, weekDay } from '#lib/intl.js';
import { memberNames } from '#lib/member-names.js';
import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { nameOf } from '#lib/template-names.js';
import type { KeptCopy, TasksHere } from '#lib/kept-copy.js';
import { authContext } from './auth';
import { browserOf } from './client';
import { inDayOrder } from './plan-order';

type Here = Pick<RequestEvent, 'cookies' | 'locals'>;

/**
 * Whether children rest on this device, so that several people use it: it then keeps no tasks, as
 * without a connection nobody can be asked who they are (ADR-0050 §1).
 */
export const sharedByChildren = (here: Here) => Boolean(browserOf(here).resting);

/** Whether this browser keeps the tasks of whoever is signed in, as they chose (ADR-0050 §1). */
const keepsHere = (here: Here) =>
  here.locals.session?.keepsTasks === true && !sharedByChildren(here);

/** What the pages tell this browser about keeping tasks; null while it isn't released (CODE-20). */
export const tasksHere = (here: Here): TasksHere | null =>
  here.locals.flags['offline-tasks']
    ? { account: here.locals.session?.accountId ?? null, keeps: keepsHere(here) }
    : null;

/** When a task can be done, in words that are right on any later day. */
function whenIn(task: KeptTask, timeZone: string, locale: string) {
  if (task.kind === 'times') {
    const { start, end } = task;
    return momentsBetween(start.epochMilliseconds, end.epochMilliseconds, timeZone, locale);
  }
  // It says so on that day too, as on the plan of others.
  if (task.dueOn) return m['plan.due-from']({ day: weekDay(task.dueOn.toString(), locale) });
  const first = task.start.toString();
  const last = task.end.subtract({ days: 1 }).toString();
  if (task.anyTime) return m['kept.until']({ day: weekDay(last, locale) });
  return first === last ? weekDay(first, locale) : nearDays({ first, last }, locale);
}

/** What a task that they did says, such as that a head has to approve it first (ADR-0006 §4). */
const whenDone = (task: KeptTask, approval: boolean) =>
  approval && task.waits ? m['plan.waits']() : m['kept.done']();

/**
 * The order of a household's tasks on each day the copy can be shown on, as the plan has them that day,
 * open ones first (ADR-0050 §4).
 */
const ordersOf = ({ days, tasks, timeZone }: KeptHousehold, now: Temporal.Instant) =>
  days.map((day, index) => ({
    from: Math.max(0, day.toZonedDateTime(timeZone).toInstant().since(now).total('milliseconds')),
    order: inDayOrder(tasks, ({ places }) => places[index] ?? { in: 'later' })
      .sort((a, b) => Number(a.done) - Number(b.done))
      .map((task) => tasks.indexOf(task)),
  }));

/** What this browser keeps of someone's `households`, in words, as the page that shows it has none. */
function copyOf(
  households: KeptHousehold[],
  now: Temporal.Instant,
  locale: string,
  approval: boolean,
) {
  const lasts = Temporal.Duration.from({ hours: 24 * keptTaskDays }).total('milliseconds');
  const [first] = households;
  const zoned = first && now.toZonedDateTimeISO(first.timeZone);
  const copy: KeptCopy = {
    lasts,
    language: getLocale(),
    words: {
      title: zoned
        ? m['kept.as-of']({
            day: weekDay(zoned.toPlainDate().toString(), locale),
            time: timeOf(now.epochMilliseconds, first.timeZone, locale),
          })
        : m['kept.none'](),
      hint: m['kept.hint'](),
      none: m['kept.none'](),
      notSent: m['kept.not-sent'](),
      notKept: m['kept.not-kept'](),
    },
    households: households.map((household) => ({
      id: household.id,
      // Only where there is something to tell apart (§2).
      name: households.length > 1 ? household.name : null,
      lasts: household.ends?.since(now).total('milliseconds') ?? lasts,
      days: ordersOf(household, now),
      tasks: household.tasks.map((task) => ({
        id: task.occurrence,
        name: nameOf(task.task),
        when: whenIn(task, household.timeZone, locale),
        done: task.done ? whenDone(task, approval) : null,
      })),
    })),
  };
  return copy;
}

/** Why one wasn't marked done, in words (ADR-0050 §5). */
function whyNot({ task, result }: Sent) {
  if (task === null || result.ok) return m['kept.gone']();
  const name = nameOf(task);
  if (result.error === 'already-done') {
    const doers = memberNames(result.doers, { you: '', locale: getLocale() });
    return m['plan.already-done']({ task: name, doers });
  }
  if (result.error === 'week-over') return m['plan.complete-week-over']({ task: name });
  if (result.error === 'not-found') return m['kept.not-yours']({ task: name });
  return m['plan.not-completable']({ task: name });
}

/**
 * Marks done what `session`'s account ticked on this device without a connection, and gives what
 * became of it, in words, with a new copy, or none when this browser keeps none. Null when `ticked`
 * isn't what a device sends.
 */
export async function exchange(here: Here, session: Session, ticked: unknown) {
  const context = await authContext();
  const sent = await sendTicked(context, session.accountId, ticked);
  if (!sent) return null;
  const now = context.clock.now();
  const households = await keptTasks(context, session.accountId);
  const approval = here.locals.flags['child-approval'];
  const waiting = new Set(
    households.flatMap(({ tasks }) =>
      tasks.filter(({ waits }) => approval && waits).map(({ occurrence }) => occurrence),
    ),
  );
  const names = (waits: boolean) =>
    sent.flatMap(({ occurrence, task, done }) =>
      task && done && waiting.has(occurrence) === waits ? [nameOf(task)] : [],
    );
  const said = (list: string[]) => m['plan.sent']({ tasks: listOf(list, getLocale()) });
  const [counts, waits] = [names(false), names(true)];
  const locale = formattingLocale(getLocale(), session.culture);
  return {
    said: [
      ...(counts.length > 0 ? [said(counts)] : []),
      ...(waits.length > 0 ? [`${said(waits)} ${m['plan.waits']()}`] : []),
      ...new Set(sent.filter(({ done }) => !done).map(whyNot)),
    ],
    copy: keepsHere(here) ? copyOf(households, now, locale, approval) : null,
  };
}
