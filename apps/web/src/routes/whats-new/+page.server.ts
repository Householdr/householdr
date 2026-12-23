import { openWhatsNew } from '@householdr/application';
import { error, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { newestOf, whatsNewEntries } from '#lib/server/whats-new.js';
import type { PageServerLoad } from './$types';

/**
 * What's new in the app, for adults (ADR-0032). Opening it takes the "new" marker away. For a child,
 * and while there are no entries, the page isn't there.
 */
export const load = (async ({ locals, cookies }) => {
  if (!locals.session) redirect(303, '/sign-in');
  const { db } = await authContext();
  const entries = whatsNewEntries(cookies);
  const result = await openWhatsNew({ db, account: locals.session.accountId }, newestOf(entries));
  if (!result.ok) error(404);
  return {
    entries: entries.map(({ number, date, title, text }) => ({
      ...{ number, date },
      ...{ title: title(), text: text() },
    })),
  };
}) satisfies PageServerLoad;
