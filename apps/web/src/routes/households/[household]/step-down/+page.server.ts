import { stepDown, stepDownOptions } from '@householdr/application';
import { error, fail, redirect } from '@sveltejs/kit';
import { signInContext } from '#lib/server/sign-in-context.js';
import { recoveryWaitDays } from '#lib/server/recovery-wait.js';
import type { Actions, PageServerLoad } from './$types';

/** What stepping down does, and for the last head, who can become head (ADR-0018 §4). */
export const load = (async ({ locals }) => {
  const result = await stepDownOptions(await signInContext(locals));
  if (!result.ok) error(403);
  const { household, expected, successors, needsTwoFactors, confirm } = result;
  return {
    household,
    expected,
    successors,
    needsTwoFactors,
    confirm,
    waitDays: await recoveryWaitDays(locals),
  };
}) satisfies PageServerLoad;

/** A field as sent, if it was. */
const sent = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : undefined);

export const actions = {
  // Steps down, at once or once the successor they ask accepts (ADR-0018 §4, clarification).
  default: async ({ locals, params, request }) => {
    const context = await signInContext(locals);
    const form = await request.formData();
    // What the page they sent said, not what holds now, as for leaving (ADR-0018 §2).
    const [expected, successor] = [sent(form.get('expected')), sent(form.get('successor'))];
    const result = await stepDown(context, { expected, successor });
    const household = `/households/${params.household}`;
    // Stepping down closed it, so it can't be opened any more (ADR-0012 §6, clarification).
    if (result.ok && result.closed) redirect(303, '/?closed');
    if (result.ok) redirect(303, `${household}?${result.waits ? 'proposed' : 'stepped-down'}`);
    if (result.error === 'not-allowed') error(403);
    // After a recovery with a code, the page says how long it waits (ADR-0030 §2).
    if (result.error === 'recovery-wait') redirect(303, `${household}/step-down`);
    // An old sign-in: the page asks to confirm it is them first (ADR-0010 §6).
    if (result.error === 'not-recent') redirect(303, `${household}/step-down`);
    // The choice stays chosen (UI-10).
    return fail(result.error === 'invalid' ? 400 : 409, {
      problem: result.error,
      successor: successor ?? null,
    });
  },
} satisfies Actions;
