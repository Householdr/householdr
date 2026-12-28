import {
  cultureFor,
  deleteExpiredPushes,
  leadsTo,
  preparePush,
  pushSent,
  queueDuePushes,
  queueDueReminders,
  type JobQueue,
  type Jobs,
  type Logger,
  type PreparedPush,
  type Push,
  type PushContent,
  type PushDeliveryContext,
} from '@householdr/application';
import { cutNames, sentence } from './notification-text';

/** What the pushes' jobs need: delivering them, and the push port, without which none is offered. */
export interface PushesContext extends Omit<PushDeliveryContext, 'pushOffered'> {
  push: Push | null;
}

/** Delivery's context: push is offered only with the push port (ADR-0014 §7, clarification). */
export const delivery = (context: PushesContext): PushDeliveryContext => ({
  ...context,
  pushOffered: context.push !== null,
});

/** Queues the pushes that are due, every minute (ADR-0014 §7). */
export async function tickPushes(context: PushesContext & { queue: JobQueue; logger: Logger }) {
  const { queue, logger } = context;
  await queueDuePushes({ ...delivery(context), queue, logger });
}

/**
 * Writes the reminders that are due, with their pushes, every minute, with the plans' tick
 * (ADR-0014 §7).
 */
export async function tickReminders(context: PushesContext & { queue: JobQueue; logger: Logger }) {
  const { queue, logger } = context;
  await queueDueReminders({ ...delivery(context), queue, logger });
}

/** Forgets when pushes were sent, two days on (ADR-0012 §2, clarification). */
export async function forgetSentPushes(context: PushesContext) {
  await deleteExpiredPushes(context);
}

/** How many tasks a reminder's push names, so that it stays small enough for a push service. */
const namedTasks = 5;

/**
 * What a push says (ADR-0014 §6, clarification): the household it comes from, the notification's
 * sentence as its list says it or less, and the page it leads to, as its list's link does
 * (`leadsTo`). A reminder may be about any number of tasks, so its push cuts their names and names
 * only some.
 */
export function pushContent(push: PreparedPush, householdId: string): PushContent {
  const { about, culture } = push;
  const household = `/households/${householdId}`;
  const page = leadsTo(about.kind);
  return {
    title: push.household,
    body:
      about.kind === 'reminder.due'
        ? sentence(cutNames(about, culture), culture, namedTasks)
        : sentence(about, culture),
    path: page === 'household' ? household : `${household}/${page}`,
  };
}

/**
 * Sends a notification's push to every device its member turned push on for, if it should go now
 * (ADR-0014 §7), and records what came of it.
 */
export async function deliverPush(context: PushesContext, job: Jobs['notification-push']) {
  const { push } = context;
  const prepared = await preparePush(delivery(context), job);
  if (!prepared || !push) return;
  const culture = cultureFor(prepared.culture, context.flags);
  const content = pushContent({ ...prepared, culture }, job.household);
  const outcomes = await Promise.all(
    prepared.targets.map(async (target) => ({
      endpoint: target.endpoint,
      outcome: await push.send(target, content),
    })),
  );
  await pushSent(delivery(context), {
    ...job,
    account: prepared.account,
    place: prepared.place,
    outcomes,
  });
}
