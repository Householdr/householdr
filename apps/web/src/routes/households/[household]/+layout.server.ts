import { setupProgress } from '@householdr/application';
import { authContext } from '#lib/server/auth.js';
import type { LayoutServerLoad } from './$types';

/**
 * For a head, where setting up the household is, which the pages of its steps show (ADR-0007 §2,
 * clarification); null for anyone else, once it has started, and while onboarding's release flag
 * is off (CODE-20).
 */
export const load = (async ({ locals }) => {
  const { flags, membership } = locals;
  if (!flags.onboarding || membership?.member.role !== 'head') return { setup: null };
  const { db, clock } = await authContext();
  const result = await setupProgress({ db, clock, ...membership });
  return { setup: result.ok ? { next: result.next, tasks: result.tasks } : null };
}) satisfies LayoutServerLoad;
