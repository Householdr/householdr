import { finishSetupStep, setupProgress } from '@householdr/application';
import { error, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { setupRoutes } from '#lib/setup-routes.js';
import type { SetupStep } from '@householdr/domain';
import type { RequestHandler } from './$types';

/**
 * The household's context for the head setting it up; the guard has checked that they are one of
 * its members (ADR-0017 §2). There only while onboarding's release flag is on (CODE-20).
 */
async function setupContext(locals: App.Locals) {
  if (!locals.flags.onboarding || !locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/** The page of `step`, in household `id`. */
const pageOf = (step: SetupStep, id: string) => setupRoutes[step].replace('[household]', id);

/**
 * Takes a head to the step where setting up resumes (ADR-0007 §2, clarification), and everyone
 * else to the household's page.
 */
export const GET: RequestHandler = async ({ locals }) => {
  const context = await setupContext(locals);
  const result = await setupProgress(context);
  redirect(303, pageOf(result.ok ? result.next : 2, context.householdId));
};

/**
 * Finishes or skips a step, then goes on to the one setting up is at (ADR-0007 §2, clarification).
 */
export const POST: RequestHandler = async ({ locals, request }) => {
  const context = await setupContext(locals);
  const step = Number((await request.formData()).get('step'));
  const result = await finishSetupStep(context, { step });
  if (result.ok) redirect(303, pageOf(result.next, context.householdId));
  if (result.error === 'not-allowed') error(403);
  if (result.error === 'invalid') error(400);
  // Another head started it meanwhile: its page has nothing left to set up.
  redirect(303, pageOf(2, context.householdId));
};
