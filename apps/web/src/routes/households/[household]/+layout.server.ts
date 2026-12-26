import { setupProgress } from '@householdr/application';
import { authContext } from '#lib/server/auth.js';
import type { LayoutServerLoad } from './$types';

/**
 * Whether the household's pages have a menu (ADR-0011 §2, clarification): not for a head who is
 * still setting it up, whose way leads from step to step.
 *
 * For a head, where setting up the household is, which the pages of its steps show (ADR-0007 §2,
 * clarification); null for anyone else, and once it has started.
 */
export const load = (async ({ locals }) => {
  const { membership } = locals;
  if (membership?.member.role !== 'head') return { menu: true, setup: null };
  const { db, clock } = await authContext();
  const result = await setupProgress({ db, clock, ...membership });
  const setup = result.ok ? { next: result.next, tasks: result.tasks } : null;
  return { menu: setup === null, setup };
}) satisfies LayoutServerLoad;
