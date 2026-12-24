import {
  accountDeletionOf,
  deleteAccount,
  managedChildrenOf,
  showsAgain,
} from '@householdr/application';
import { deletionByGuardian } from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { guardian } from '#lib/server/guardian.js';
import type { Actions, PageServerLoad } from './$types';

/** The child of `account`'s that the page is about, by the id in its address; none if they guard no such one. */
const guarded = async (
  context: Parameters<typeof managedChildrenOf>[0],
  account: string,
  child: string,
) => (await managedChildrenOf(context, account)).find(({ id }) => id === child);

/** What the page says of each refusal. */
const refusals = { guarded: 'all-agree', suspended: 'by-operator' } as const;

/** What deleting the child's account does, for their guardian to read first (ADR-0033). */
export const load = (async ({ locals, params }) => {
  const { context, session, account } = await guardian(locals);
  const child = await guarded(context, account, params.child);
  // Whoever doesn't guard them finds no such page.
  if (!child) error(404);
  const { name } = child;
  const result = await accountDeletionOf(await deletionByGuardian(context, session, child.id));
  if (!result.ok) {
    // Without two factors, or after a recovery: the page of their children says so.
    if (result.error === 'not-allowed') redirect(303, '/children');
    // The page doesn't say why only the operator can, and neither does its data.
    return { name, refused: refusals[result.error] };
  }
  const { profiles, unguardedElsewhere, confirm, expected } = result;
  // The guardian who asks is in each of these, so none is without one.
  const households = profiles.map(({ household }) => household);
  return { name, refused: null, households, unguardedElsewhere, confirm, expected };
}) satisfies PageServerLoad;

/** A field as sent, if it was. */
const sent = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : undefined);

export const actions = {
  // Deletes the account, then to the page of their children, which says so.
  default: async ({ locals, params, request }) => {
    const { context, session, account } = await guardian(locals);
    // Also sent twice: the page of their children shows whose account is there.
    const child = await guarded(context, account, params.child);
    if (!child) redirect(303, '/children');
    const form = await request.formData();
    // How often the page was shown again because something had changed.
    const before = Math.trunc(Number(sent(form.get('shownAgain')) ?? 0));
    const shownAgain = before > 0 ? before : 0;
    const result = await deleteAccount(await deletionByGuardian(context, session, child.id), {
      // A child stays a member, so there is no history to choose a name for (ADR-0010 §10).
      ...{ shownAs: 'former member', expected: sent(form.get('expected')), shownAgain },
    });
    if (result.ok) redirect(303, '/children?account=deleted');
    if (result.error === 'changed') {
      const again = shownAgain + 1;
      return fail(409, { shownAgain: again, last: again >= showsAgain });
    }
    if (result.error === 'invalid') error(400);
    // The others say why on their own page, loaded again.
    const gone = result.error === 'not-allowed' || result.error === 'signed-out';
    redirect(303, gone ? '/children' : `/children/${child.id}/delete`);
  },
} satisfies Actions;
