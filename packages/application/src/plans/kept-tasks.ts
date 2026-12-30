import { inHousehold, occurrences, tasks } from '@householdr/db';
import { eq } from 'drizzle-orm';
import { placeOn, type DayPlace } from '@householdr/domain';
import * as v from 'valibot';
import { completeOccurrence } from '../completions/complete-occurrence';
import type { HouseholdsContext } from '../households/context';
import { householdAccess } from '../households/membership';
import type { Clock } from '../ports';
import { taskNameOf, type TaskName } from '../tasks/task-name';
import { didIt } from './own-tasks';
import { isAnyTime, ownWeeks, whenOf, type When } from './own-weeks';
import type { PlannedFor } from './view-plan';

// Someone's own tasks on their device, for when it has no connection (ADR-0050).

/** For how many days without a new copy a device shows the one it has (ADR-0050 §3). */
export const keptTaskDays = 3;

/** One of their own tasks, as their device keeps it. */
export type KeptTask = {
  occurrence: string;
  task: TaskName;
  /** Whether it can be done any time until the week ends. */
  anyTime: boolean;
  /** Whether they did it. */
  done: boolean;
  /** Whether a head has to approve that first, as for some children (ADR-0006 §4). */
  waits: boolean;
  /** Where it stands on each of the household's `days`. */
  places: DayPlace[];
} & PlannedFor &
  When;

/** What a device keeps of one household: that, and nothing of anyone else in it (ADR-0050 §2). */
export interface KeptHousehold {
  id: string;
  name: string;
  timeZone: string;
  /** When this plan week is over, and the copy of it with it (§3); null when it has no plan yet. */
  ends: Temporal.Instant | null;
  /** The days a copy made now can be shown on, from today. */
  days: Temporal.PlainDate[];
  tasks: KeptTask[];
}

/**
 * What the device of `accountId` keeps (ADR-0050 §2): their own tasks in this week's published plan,
 * in every household they belong to. As in the API, one that someone else did for
 * them, or that closed, isn't there. Reading them isn't opening a household.
 */
export async function keptTasks(
  context: HouseholdsContext & { clock: Clock },
  accountId: string,
): Promise<KeptHousehold[]> {
  const now = context.clock.now();
  const found = await ownWeeks(context, accountId, { forChildren: true });
  return found.map(({ householdId, name, timeZone, member, weeks }): KeptHousehold => {
    const today = now.toZonedDateTimeISO(timeZone).toPlainDate();
    const current = weeks.find(({ week }) => Temporal.PlainDate.compare(week.start, today) <= 0);
    if (!current) return { id: householdId, name, timeZone, ends: null, days: [], tasks: [] };
    const { week, own } = current;
    const days = Array.from({ length: keptTaskDays + 1 }, (_, day) =>
      today.add({ days: day }),
    ).filter((day) => Temporal.PlainDate.compare(day, week.end) < 0);
    const list = own
      .filter((task) => task.status === 'open' || didIt(task, member.id))
      .map((task): KeptTask => ({
        occurrence: task.occurrence,
        task: task.task,
        anyTime: isAnyTime(task, week),
        done: task.status === 'done',
        waits: task.completion?.waits ?? false,
        places: days.map((day) => placeOn(task.times, day, timeZone)),
        fixed: task.fixed,
        window: task.window,
        date: task.date,
        anyDay: task.anyDay,
        dueOn: task.dueOn,
        ...whenOf(task, week),
      }));
    const ends = week.end.toZonedDateTime(timeZone).toInstant();
    return { id: householdId, name, timeZone, ends, days, tasks: list };
  });
}

const id = v.pipe(v.string(), v.uuid());

/** What was ticked on a device without a connection (CODE-12). */
const tickedInput = v.pipe(v.array(v.object({ household: id, occurrence: id })), v.maxLength(200));

type Completed = Awaited<ReturnType<typeof completeOccurrence>>;

/** What became of one that was ticked: the task, if it is in a household of theirs, and the answer. */
export interface Sent {
  occurrence: string;
  task: TaskName | null;
  /** Whether it is done by them, now or already, as when it was sent twice. */
  done: boolean;
  result: Completed | { ok: false; error: 'not-found' };
}

/**
 * Marks done, by `accountId` themselves, what they ticked on their device without a connection
 * (ADR-0050 §5). It counts from now, by the rules of now. Only a task that is still theirs, as with
 * their own tools (ADR-0025 §1): one that went to someone else meanwhile isn't found, so it is never
 * picked up days later. What was sent before is done already, which changes nothing. Null when the
 * input isn't such a list.
 */
export async function sendTicked(
  context: HouseholdsContext & { clock: Clock },
  accountId: string,
  input: unknown,
): Promise<Sent[] | null> {
  const parsed = v.safeParse(tickedInput, input);
  if (!parsed.success) return null;
  const sent: Sent[] = [];
  for (const { household: householdId, occurrence } of parsed.output) {
    const member = await householdAccess(context, accountId, householdId, { opens: true });
    if (!member || member === 'paused') {
      sent.push({ occurrence, task: null, done: false, result: { ok: false, error: 'not-found' } });
      continue;
    }
    const [task] = await inHousehold(context.db, householdId, (tx) =>
      tx
        .select({ name: tasks.name, template: tasks.template })
        .from(occurrences)
        .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
        .where(eq(occurrences.id, occurrence)),
    );
    const result = await completeOccurrence(
      { ...context, householdId, member },
      { occurrence },
      { onlyOwn: true },
    );
    const done =
      result.ok ||
      (result.error === 'already-done' && result.doers.some(({ id: doer }) => doer === member.id));
    sent.push({ occurrence, done, task: task ? taskNameOf(task) : null, result });
  }
  return sent;
}
