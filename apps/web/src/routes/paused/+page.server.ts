import { accountAddress } from '@householdr/auth';
import { error } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { reportContact } from '#lib/server/report-contact.js';
import type { PageServerLoad } from './$types';

export const load = (async ({ locals }) => {
  if (!locals.session) error(401);
  const address = await accountAddress(await authContext(), locals.session);
  return { contact: reportContact(), managed: address === null };
}) satisfies PageServerLoad;
