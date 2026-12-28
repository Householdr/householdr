import { answer, withAccessKey } from '#lib/server/access-key.js';
import { ownTasksFor } from '#lib/server/own-tasks.js';
import type { RequestHandler } from './$types';

// Someone's own tasks, for a tool of theirs with their access key (ADR-0025 §1).
export const GET: RequestHandler = (event) =>
  withAccessKey(event, async (holder) =>
    answer(200, { tasks: await ownTasksFor(event.locals, holder) }),
  );
