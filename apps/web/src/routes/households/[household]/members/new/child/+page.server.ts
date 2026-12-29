import { addChild } from '@householdr/application';
import { error, fail } from '@sveltejs/kit';
import { m } from '#lib/paraglide/messages.js';
import { addingContext, viewAdding } from '#lib/server/adding.js';
import { consentIn } from '#lib/server/consent.js';
import type { Actions, PageServerLoad } from './$types';

export const load = (({ locals }) => viewAdding(locals)) satisfies PageServerLoad;

export const actions = {
  // Adds a child's profile, once the head confirms their parental responsibility (ADR-0007 §2,
  // ADR-0039 §2).
  default: async ({ locals, request }) => {
    const context = await addingContext(locals);
    const form = await request.formData();
    const [name, birthDate] = [form.get('name'), form.get('birthDate')];
    const { consent, consentText } = consentIn(form, m['household.child-consent']);
    const result = await addChild({ ...context, consentText }, { name, birthDate, consent });
    if (result.ok) return { added: result.name };
    if (result.error === 'not-allowed') error(403);
    // What was entered stays in the form (UI-10).
    const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : '');
    return fail(400, {
      problems: result.problems,
      values: { name: text(name), birthDate: text(birthDate), consent },
    });
  },
} satisfies Actions;
