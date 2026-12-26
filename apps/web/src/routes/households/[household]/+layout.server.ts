import { setupProgress } from '@householdr/application';
import { authContext } from '#lib/server/auth.js';
import type { LayoutServerLoad } from './$types';

/**
 * Whether the household's pages have a menu (ADR-0011 §2, clarification): not for a head who is
 * still setting it up, whose way leads from step to step, also while their powers wait for two
 * factors (ADR-0037 §1).
 *
 * For a head with those powers, where setting up the household is, which the pages of its steps show (ADR-0007 §2,
 * clarification); null for anyone else, once it has started, and while onboarding's release flag
 * is off (CODE-20).
 */
export const load = (async ({ locals }) => {
  const { flags, membership } = locals;
  if (!flags.onboarding || membership?.member.role !== 'head') {
    return { menu: flags.onboarding, setup: null };
  }
  const { db, clock } = await authContext();
  const result = await setupProgress({ db, clock, ...membership });
  if (result.ok) return { menu: false, setup: { next: result.next, tasks: result.tasks } };
  return { menu: result.error === 'already-started', setup: null };
}) satisfies LayoutServerLoad;
