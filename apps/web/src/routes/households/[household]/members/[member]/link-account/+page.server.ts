import { accountsToLink, guardiansFor, linkManagedAccount } from '@householdr/application';
import { error, fail, redirect } from '@sveltejs/kit';
import { signInContext } from '#lib/server/sign-in-context.js';
import type { Actions, PageServerLoad } from './$types';

/** A head's context, while linking a child's account is released (CODE-20). */
function linkingContext(locals: App.Locals) {
  if (!locals.flags['children-accounts']) error(404);
  return signInContext(locals);
}

/** The accounts a head who is a guardian may link to a child's profile here (ADR-0010 §9). */
export const load = (async ({ locals, params }) => {
  const context = await linkingContext(locals);
  const result = await accountsToLink(context, { member: params.member });
  if (!result.ok) error(result.error === 'not-found' ? 404 : 403);
  const { household, name, children, confirm } = result;
  // Without an account to link, the profile doesn't lead here.
  if (children.length === 0) error(404);
  // Who else looks after each, as the page of their children shows: it tells two of one name apart.
  const { accountId } = locals.session ?? error(404);
  const guardians = await Promise.all(
    children.map(({ id }) => guardiansFor(context, accountId, id)),
  );
  return {
    ...{ household, name, confirm },
    children: children.map((child, index) => ({
      ...child,
      guardians: guardians[index]?.guardians ?? [],
    })),
  };
}) satisfies PageServerLoad;

export const actions = {
  // Links it, then shows the household, which says so.
  default: async ({ locals, params, request }) => {
    const context = await linkingContext(locals);
    const sent = (await request.formData()).get('child');
    const child = typeof sent === 'string' ? sent : '';
    if (child === '') return fail(400, { child, problem: 'none' as const });
    const result = await linkManagedAccount(context, { member: params.member, child });
    if (result.ok) redirect(303, `/households/${params.household}?linked`);
    switch (result.error) {
      case 'birth-date':
        return fail(409, { child, problem: 'birth-date' as const });
      case 'guardians':
        return fail(409, { child, problem: 'guardians' as const, guardians: result.guardians });
      case 'suspended':
        return fail(403, { child, problem: 'by-operator' as const });
      default:
        // Something changed meanwhile, or the sign-in is an old one: the page, loaded again, says
        // what is in the way, or offers the accounts that are left.
        redirect(303, `/households/${params.household}/members/${params.member}/link-account`);
    }
  },
} satisfies Actions;
