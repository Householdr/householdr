import { accounts, type Database } from '@householdr/db';
import { eq } from 'drizzle-orm';
import type { Clock, Flags } from '../ports';
import type { TaskName } from '../tasks/task-name';
import { ownWeeks, whenOf, type OwnAssignment, type When } from './own-weeks';

/** One of someone's own tasks, as a tool with their access key gets it (ADR-0025 §1). */
export type OwnTask = {
  id: string;
  task: TaskName;
  /** The household's name. */
  household: string;
  /** Whether they did it; only for a key that may mark tasks done. */
  done?: boolean;
} & When;

/** What a tool needs to read someone's own tasks. */
export interface OwnTasksContext {
  db: Database;
  clock: Clock;
  flags?: Flags;
}

/**
 * The own tasks of `accountId` in the published plans of this week and the next, in every household
 * they belong to, and their culture, to write names in (ADR-0025 §1). As their calendar shows them, so
 * without whether they are done, unless `mayMark`: then only those that are open or that they did, and
 * which of the two. It never says who else did one, or when.
 */
export async function ownTasks(
  context: OwnTasksContext,
  { accountId, mayMark }: { accountId: string; mayMark: boolean },
): Promise<{ culture: string; tasks: OwnTask[] }> {
  const [account] = await context.db
    .select({ culture: accounts.culture })
    .from(accounts)
    .where(eq(accounts.id, accountId));
  if (!account) throw new Error('A key of an account that is gone.');
  const tasks = (await ownWeeks(context, accountId)).flatMap(({ name, member, weeks }) =>
    weeks.flatMap(({ week, own }) =>
      own
        .filter((task) => !mayMark || task.status === 'open' || didIt(task, member.id))
        .map((task): OwnTask => ({
          id: task.id,
          task: task.task,
          household: name,
          ...whenOf(task, week),
          ...(mayMark && { done: task.status === 'done' }),
        })),
    ),
  );
  return { culture: account.culture, tasks };
}

/** Whether `member` is one of those who did it. */
export const didIt = ({ completion }: OwnAssignment, member: string) =>
  completion?.doers.some(({ id }) => id === member) ?? false;
