import {
  accountPushSent,
  cultureFor,
  deleteExpiredPushes,
  deleteOldAccountPushes,
  leadsTo,
  prepareAccountPush,
  preparePush,
  pushSent,
  queueDueAccountPushes,
  queueDuePushes,
  queueDueReminders,
  takeOverDay,
  type JobQueue,
  type Jobs,
  type Logger,
  type PreparedAccountPush,
  type PreparedPush,
  type Push,
  type PushContent,
  type PushDeliveryContext,
} from '@householdr/application';
import { m } from './lib/paraglide/messages.js';
import { cutNames, longDay, sayIn, sentence } from './notification-text';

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
  // Whatever fails in a household, the others that are due are queued too.
  try {
    await queueDueAccountPushes({ ...delivery(context), queue });
  } finally {
    await queueDuePushes({ ...delivery(context), queue, logger });
  }
}

/**
 * Writes the reminders that are due, with their pushes, every minute, with the plans' tick
 * (ADR-0014 §7).
 */
export async function tickReminders(context: PushesContext & { queue: JobQueue; logger: Logger }) {
  const { queue, logger } = context;
  await queueDueReminders({ ...delivery(context), queue, logger });
}

/** Forgets when pushes were sent, two days on, and those too late to send (ADR-0012 §2, §5). */
export async function forgetSentPushes(context: PushesContext) {
  try {
    await deleteOldAccountPushes(context);
  } finally {
    await deleteExpiredPushes(context);
  }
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

/** Sends `content` to each of an account's devices, and says what came of each. */
const sendTo = (push: Push, targets: PreparedPush['targets'], content: PushContent) =>
  Promise.all(
    targets.map(async (target) => ({
      endpoint: target.endpoint,
      outcome: await push.send(target, content),
    })),
  );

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
  const outcomes = await sendTo(push, prepared.targets, content);
  await pushSent(delivery(context), {
    ...job,
    account: prepared.account,
    place: prepared.place,
    outcomes,
  });
}

/**
 * What an account message's push says, and the page it leads to. A guardian's never says which child,
 * nor which household (ADR-0014 §2); a child's own is about taking their account over (ADR-0043 §4).
 */
const accountMessages = {
  'child-removed': [m['push.child-removed'], '/'],
  'child-took-over': [m['push.child-took-over'], '/'],
  'child-takes-over': [m['push.child-takes-over'], '/children'],
  'child-take-over-ended': [m['push.child-take-over-ended'], '/children'],
  'take-over-started': [m['push.take-over-started'], '/security#take-over'],
  'take-over-ended': [m['push.take-over-ended'], '/security'],
  'child-take-over-checking': [m['push.child-take-over-checking'], '/children'],
  'child-take-over-goes-ahead': [m['push.child-take-over-goes-ahead'], '/children'],
  'take-over-checking': [m['push.take-over-checking'], '/security#take-over'],
  'take-over-goes-ahead': [m['push.take-over-goes-ahead'], '/security#take-over'],
} as const;

/**
 * What an account message's push says, in the language of whoever gets it (ADR-0014 §6). It comes
 * from no household, so it has the app's name.
 */
export const accountPushContent = ({
  kind,
  at,
  culture,
}: Pick<PreparedAccountPush, 'kind' | 'at' | 'culture'>): PushContent => {
  const [body, path] = accountMessages[kind];
  // It is written as the 7 days start, so it counts them from then.
  const day = longDay(takeOverDay(at), culture);
  return { title: 'Householdr', body: body({ day }, sayIn(culture)), path };
};

/** Sends an account message's push to every device its account turned push on for (ADR-0014 §7). */
export async function deliverAccountPush(context: PushesContext, job: Jobs['account-push']) {
  const { push } = context;
  const prepared = await prepareAccountPush(delivery(context), job);
  if (!prepared || !push) return;
  const { account, place, targets, kind, at } = prepared;
  const culture = cultureFor(prepared.culture, context.flags);
  const outcomes = await sendTo(push, targets, accountPushContent({ kind, at, culture }));
  await accountPushSent(delivery(context), { ...job, account, place, outcomes });
}
