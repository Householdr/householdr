import {
  keptTaskDays,
  keptTasks,
  sendTicked,
  type KeptTask,
  type Sent,
} from '@householdr/application';
import type { Session } from '@householdr/auth';
import type { RequestEvent } from '@sveltejs/kit';
import {
  dayAndTime,
  formattingLocale,
  listOf,
  momentsBetween,
  nearDays,
  weekDay,
} from '#lib/intl.js';
import { memberNames } from '#lib/member-names.js';
import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { nameOf } from '#lib/template-names.js';
import type { KeptCopy, TasksHere } from '#lib/kept-copy.js';
import { authContext } from './auth';
import { browserOf } from './client';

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
  const first = task.start.toString();
  const last = task.end.subtract({ days: 1 }).toString();
  if (task.anyTime) return m['kept.until']({ day: weekDay(last, locale) });
  return first === last ? weekDay(first, locale) : nearDays({ first, last }, locale);
}

/** What this browser keeps of `session`'s own tasks, in words, as the page that shows it has none. */
async function copyFor(session: Session): Promise<KeptCopy> {
  const context = await authContext();
  const now = context.clock.now();
  const locale = formattingLocale(getLocale(), session.culture);
  const households = await keptTasks(context, session.accountId);
  const timeZone = households[0]?.timeZone ?? 'UTC';
  return {
    lasts: Temporal.Duration.from({ hours: 24 * keptTaskDays }).total('milliseconds'),
    language: getLocale(),
    words: {
      title: m['kept.as-of']({ moment: dayAndTime(now.epochMilliseconds, timeZone, locale) }),
      hint: m['kept.hint'](),
      none: m['kept.none'](),
      done: m['kept.done'](),
      notSent: m['kept.not-sent'](),
      notKept: m['kept.not-kept'](),
    },
    households: households.map(({ id, name, ends, tasks, timeZone: zone }) => ({
      id,
      // Only where there is something to tell apart (§2).
      name: households.length > 1 ? name : null,
      lasts: ends.since(now).total('milliseconds'),
      tasks: tasks.map((task) => ({
        id: task.occurrence,
        name: nameOf(task.task),
        when: whenIn(task, zone, locale),
        done: task.done,
      })),
    })),
  };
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
  const sent = await sendTicked(await authContext(), session.accountId, ticked);
  if (!sent) return null;
  const done = sent.flatMap(({ task, done: isDone }) => (task && isDone ? [nameOf(task)] : []));
  const not = sent.filter((one) => !one.done);
  return {
    said: [
      ...(done.length > 0 ? [m['plan.sent']({ tasks: listOf(done, getLocale()) })] : []),
      ...new Set(not.map(whyNot)),
    ],
    copy: keepsHere(here) ? await copyFor(session) : null,
  };
}
