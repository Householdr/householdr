import {
  approveCompletion,
  setApproval,
  undoCompletion,
  viewApprovals,
} from '@householdr/application';
import { error, fail } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { flagsOf } from '#lib/server/current-flags.js';
import { nameOf } from '#lib/template-names.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for a head approving what children did; the guard has checked that they
 * are one of its members (ADR-0017 §2). The page exists only while its release flag is on (CODE-20).
 */
async function approvingContext(locals: App.Locals) {
  if (!locals.flags['child-approval'] || !locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, flags: flagsOf(locals), ...locals.membership };
}

/** Which children's tasks wait for approval, and those that wait now (ADR-0006 §4). */
export const load = (async ({ locals }) => {
  const context = await approvingContext(locals);
  const result = await viewApprovals(context);
  if (!result.ok) error(result.error === 'not-found' ? 404 : 403);
  return {
    children: result.children,
    waiting: result.waiting.map(({ id, task, day, when, doers, mayUndo }) => ({
      id,
      task: nameOf(task),
      day: day.toString(),
      when,
      doers,
      mayUndo,
    })),
    you: context.member.id,
  };
}) satisfies PageServerLoad;

const field = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
};

export const actions = {
  // Approves what a child did, which then counts.
  approve: async ({ locals, request }) => {
    const context = await approvingContext(locals);
    const completion = field(await request.formData(), 'completion');
    const result = await approveCompletion(context, { completion });
    if (result.ok) return { done: 'approved' as const };
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'invalid') error(400);
    return fail(409, { problem: result.error });
  },

  // It wasn't done after all: undone, as from the plan, within its week.
  notDone: async ({ locals, request }) => {
    const context = await approvingContext(locals);
    const completion = field(await request.formData(), 'completion');
    const result = await undoCompletion(context, { completion });
    if (result.ok) return { done: 'reopened' as const };
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'invalid') error(400);
    return fail(409, { problem: result.error });
  },

  // Turns approval on or off for a child.
  set: async ({ locals, request }) => {
    const context = await approvingContext(locals);
    const form = await request.formData();
    const member = field(form, 'member');
    const on = { on: true, off: false }[field(form, 'approval')];
    const result = await setApproval(context, { member, on });
    if (result.ok) return { set: member };
    if (result.error === 'not-found') error(404);
    error(result.error === 'invalid' ? 400 : 403);
  },
} satisfies Actions;
