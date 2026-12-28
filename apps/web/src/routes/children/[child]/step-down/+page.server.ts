import { isLastGuardian, stepDownAsGuardian } from '@householdr/application';
import { signedInRecently } from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { guardedChild, guardian } from '#lib/server/guardian.js';
import { recoveryWaitDays } from '#lib/server/recovery-wait.js';
import type { Actions, PageServerLoad } from './$types';

/** What stepping down as a guardian of the child does, to read first (ADR-0010 §9). */
export const load = (async ({ locals, params }) => {
  const { context, session, account } = await guardian(locals);
  const child = await guardedChild(context, account, params.child);
  // Whoever doesn't guard them finds no such page.
  if (!child) error(404);
  return {
    name: child.name,
    last: await isLastGuardian(context, child.id),
    waitDays: await recoveryWaitDays(locals),
    confirm: !(await signedInRecently(context, session)),
  };
}) satisfies PageServerLoad;

export const actions = {
  // Then to the page of their children, which says so.
  default: async ({ locals, params }) => {
    const { context, session, account } = await guardian(locals);
    const recentSignIn = await signedInRecently(context, session);
    const result = await stepDownAsGuardian({ ...context, account, recentSignIn }, params);
    if (result.ok) redirect(303, '/children?changed=guardian-left');
    // Also sent twice: the page of their children shows whose account is there.
    if (result.error === 'not-allowed') redirect(303, '/children');
    // The page, loaded again, says what is in the way.
    return fail(409, { failed: true });
  },
} satisfies Actions;
