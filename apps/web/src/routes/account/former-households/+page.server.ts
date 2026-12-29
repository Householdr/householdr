import { changeShownAs, formerHouseholdsOf } from '@householdr/application';
import { error, fail } from '@sveltejs/kit';
import { ownAccount } from '#lib/server/own-account.js';
import type { Actions, PageServerLoad } from './$types';

/** The households the account has left (ADR-0018 §2, clarifications). */
export const load = (async ({ locals }) => {
  const found = await formerHouseholdsOf(await ownAccount(locals));
  if (!found.ok) error(403);
  return { formerHouseholds: found.households };
}) satisfies PageServerLoad;

/** A field as sent, if it was. */
const sent = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : undefined);

export const actions = {
  // Changes how one of them shows the person.
  default: async ({ locals, request }) => {
    const context = await ownAccount(locals);
    const form = await request.formData();
    const member = sent(form.get('member')) ?? null;
    const shownAs = sent(form.get('shownAs')) ?? null;
    const result = await changeShownAs(context, {
      ...{ household: sent(form.get('household')), member, shownAs },
      version: Number(form.get('version')),
    });
    if (result.ok) return { member, shownAs, problem: null, now: null };
    if (result.error === 'not-allowed') error(403);
    // The choice stays chosen, at the version the page loads now (UI-10, ADR-0019 §5).
    const status = { invalid: 400, 'not-found': 404, conflict: 409 }[result.error];
    const now = result.error === 'conflict' ? result.current.shownAs : null;
    return fail(status, { member, shownAs, problem: result.error, now });
  },
} satisfies Actions;
