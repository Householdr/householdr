import {
  askGuardians,
  birthDateToCorrect,
  correctBirthDate,
  isAsked,
} from '@householdr/application';
import { signedInRecently } from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { guardedChild, guardian } from '#lib/server/guardian.js';
import type { Actions, PageServerLoad } from './$types';

/** The birth date kept for a child, for a guardian to correct (ADR-0012 §6, ADR-0033). */
export const load = (async ({ locals, params }) => {
  const { context, session, account } = await guardian(locals);
  const child = await guardedChild(context, account, params.child);
  // Whoever doesn't guard them finds no such page.
  if (!child) error(404);
  const kept = await birthDateToCorrect({ ...context, guardian: account }, child.id);
  // Without two factors, or after a recovery: the page of their children says so.
  if (!kept) redirect(303, '/children');
  return {
    ...{ name: child.name, ...kept, asked: await isAsked(context, child.id) },
    confirm: !(await signedInRecently(context, session)),
  };
}) satisfies PageServerLoad;

export const actions = {
  // Corrects it for a sole guardian, or asks the others to agree; the page of their children then
  // says so.
  default: async ({ locals, params, request }) => {
    const { context, session, account } = await guardian(locals);
    const child = await guardedChild(context, account, params.child);
    if (!child) redirect(303, '/children');
    const sent = (await request.formData()).get('birthDate');
    const birthDate = typeof sent === 'string' ? sent : '';
    const recentSignIn = await signedInRecently(context, session);
    const input = { child: child.id, birthDate };
    const result = await correctBirthDate({ ...context, guardian: account, recentSignIn }, input);
    if (result.ok) redirect(303, '/children?changed=birth-date-changed');
    if (result.error === 'invalid') return fail(400, { birthDate, problem: 'invalid' as const });
    if (result.error === 'suspended') {
      return fail(403, { birthDate, problem: 'by-operator' as const });
    }
    if (result.error === 'not-allowed') redirect(303, '/children');
    if (result.error === 'guarded') {
      const wish = { kind: 'account.birth-date', ...input };
      const asked = await askGuardians({ ...context, account, recentSignIn }, wish);
      if (asked.ok) redirect(303, '/children?changed=request-asked');
      if (asked.error === 'later') return fail(429, { birthDate, problem: 'later' as const });
    }
    // The page, loaded again, says what is in the way.
    redirect(303, `/children/${child.id}/birth-date`);
  },
} satisfies Actions;
