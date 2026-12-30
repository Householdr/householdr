import { requestPasswordReset } from '@householdr/auth';
import { fail } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import type { Actions } from './$types';

export const actions = {
  // Asks for a link to choose a new password (ADR-0010 §8).
  default: async ({ request }) => {
    const email = (await request.formData()).get('email');
    const typed = typeof email === 'string' ? email : '';
    const result = await requestPasswordReset(await authContext(), { email });
    if (!result.ok) return fail(400, { email: typed, error: result.error });
    // The same answer whether or not the address has an account (ADR-0010 §2).
    return { email: typed, sent: true as const };
  },
} satisfies Actions;
