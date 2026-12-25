import { tasks, type Transaction } from '@householdr/db';
import { eq } from 'drizzle-orm';

/** Whether the household has a task, of any kind: without one there is nothing to plan (ADR-0007 §2). */
export async function hasTasks(tx: Transaction): Promise<boolean> {
  const some = await tx
    .select({ id: tasks.id })
    .from(tasks)
    .where(eq(tasks.removed, false))
    .limit(1);
  return some.length > 0;
}
