import { viewHousehold } from '@householdr/application';
import { error } from '@sveltejs/kit';
import { authContext } from './auth.js';
import { privacyPolicy } from './privacy-policy.js';

/**
 * The household's context for a head who adds someone; the guard has checked that they are a member
 * (ADR-0017 §2). The pages exist only while onboarding's release flag is on (CODE-20).
 */
export async function addingContext(locals: App.Locals) {
  if (!locals.flags.onboarding || !locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/** What the pages to add an adult or a child show, to a head only (ADR-0007 §1). */
export async function viewAdding(locals: App.Locals) {
  const result = await viewHousehold(await addingContext(locals));
  if (!result.ok || !result.mayAddMembers) error(403);
  // For a head to pass on to whom they add (ADR-0012 §9, clarification).
  return { household: result.name, privacy: privacyPolicy() };
}
