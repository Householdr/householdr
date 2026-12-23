import { stepDown, stepDownOptions } from '@householdr/application';
import { signedInRecently } from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the head stepping down; the guard has checked that they are one of its members
 * (ADR-0017 §2), and this whether their sign-in is recent, which it needs (ADR-0010 §6). The page
 * exists only while its release flag is on (CODE-20).
 */
async function steppingDownContext(locals: App.Locals) {
  if (!locals.flags['head-proposals'] || !locals.membership || !locals.session) error(404);
  const context = await authContext();
  const recentSignIn = await signedInRecently(context, locals.session);
  return { db: context.db, clock: context.clock, ...locals.membership, recentSignIn };
}

/** What stepping down does, and for the last head, who can become head (ADR-0018 §4). */
export const load = (async ({ locals }) => {
  const result = await stepDownOptions(await steppingDownContext(locals));
  if (!result.ok) error(403);
  const { household, expected, successors, waiting, needsTwoFactors, confirm } = result;
  return {
    household,
    expected,
    successors,
    waitingFor: waiting?.name ?? null,
    needsTwoFactors,
    confirm,
  };
}) satisfies PageServerLoad;

/** A field as sent, if it was. */
const sent = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : undefined);

export const actions = {
  // Steps down, at once or once the successor they ask accepts (ADR-0018 §4, clarification).
  default: async ({ locals, params, request }) => {
    const context = await steppingDownContext(locals);
    const form = await request.formData();
    // What the page they sent said, not what holds now, as for leaving (ADR-0018 §2).
    const [expected, successor] = [sent(form.get('expected')), sent(form.get('successor'))];
    const result = await stepDown(context, { expected, successor });
    const household = `/households/${params.household}`;
    if (result.ok) redirect(303, `${household}?${result.waits ? 'proposed' : 'stepped-down'}`);
    if (result.error === 'not-allowed') error(403);
    // An old sign-in: the page asks to confirm it is them first (ADR-0010 §6).
    if (result.error === 'not-recent') redirect(303, `${household}/step-down`);
    // The choice stays chosen (UI-10).
    return fail(result.error === 'invalid' ? 400 : 409, {
      problem: result.error,
      successor: successor ?? null,
    });
  },
} satisfies Actions;
