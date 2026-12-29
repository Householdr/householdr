import { addAdult } from '@householdr/application';
import { error, fail } from '@sveltejs/kit';
import { addingContext, viewAdding } from '#lib/server/adding.js';
import type { Actions, PageServerLoad } from './$types';

export const load = (({ locals }) => viewAdding(locals)) satisfies PageServerLoad;

export const actions = {
  // Adds an adult's profile (ADR-0007 §1, §2); the page then asks to let them know (ADR-0012 §9).
  default: async ({ locals, request }) => {
    const context = await addingContext(locals);
    const name = (await request.formData()).get('name');
    const result = await addAdult(context, { name });
    if (result.ok) return { added: result.name };
    if (result.error === 'not-allowed') error(403);
    // The name stays in the form (UI-10).
    return fail(400, { invalid: true, name: typeof name === 'string' ? name : '' });
  },
} satisfies Actions;
