import { downloadDataExport } from '@householdr/application';
import { error, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import type { RequestHandler } from './$types';

/**
 * Downloads the signed-in account's own export (ADR-0012 §6, clarification): the address names no
 * export and carries no token, so it gives nobody else's. Without one, it leads back to the page
 * where one can be asked for.
 */
export const GET: RequestHandler = async ({ locals }) => {
  const { flags, session } = locals;
  if (!flags['sign-in'] || !flags['account-page'] || !flags['data-export']) error(404);
  if (!session) redirect(303, '/sign-in');
  const { db, clock } = await authContext();
  const result = await downloadDataExport({ db, clock, account: session.accountId });
  if (!result.ok) {
    if (result.error === 'not-allowed') error(403);
    redirect(303, '/account');
  }
  return new Response(result.file, {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': 'attachment; filename="householdr-data.json"',
      // Everything about a person: no browser or proxy keeps it (ADR-0012 §5).
      'cache-control': 'private, no-store',
    },
  });
};
