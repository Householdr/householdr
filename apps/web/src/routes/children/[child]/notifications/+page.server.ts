import { managedChildrenOf, notificationPreferencesOf } from '@householdr/application';
import { managedCategories } from '@householdr/domain';
import { error } from '@sveltejs/kit';
import { guardian } from '#lib/server/guardian.js';
import { formValues, offeredNow, savePreferences } from '#lib/server/notification-form.js';
import type { Actions, PageServerLoad } from './$types';

/** The child of the address, for a guardian of theirs; anyone else finds no such page. */
async function childOf(locals: App.Locals, id: string) {
  const { context, account } = await guardian(locals);
  const child = (await managedChildrenOf(context, account)).find((guarded) => guarded.id === id);
  if (!child) error(404);
  const { db, clock } = context;
  return { child, context: { db, clock, guardian: account, account: child.id } };
}

/** What a child gets notifications of, and how, which their guardians choose (ADR-0014 §3). */
export const load = (async ({ locals, params }) => {
  const { child, context } = await childOf(locals, params.child);
  const result = await notificationPreferencesOf(context);
  if (!result.ok) error(403);
  return {
    name: child.name,
    preferences: formValues(result.preferences),
    offered: offeredNow(locals, managedCategories),
  };
}) satisfies PageServerLoad;

export const actions = {
  save: async ({ locals, params, request }) => {
    const { context } = await childOf(locals, params.child);
    return savePreferences(context, await request.formData());
  },
} satisfies Actions;
