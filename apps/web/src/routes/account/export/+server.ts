import { downloadDataExport } from '@householdr/application';
import { signedInRecently } from '@householdr/auth';
import { error, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import type { RequestHandler } from './$types';

/**
 * Downloads the signed-in account's own export (ADR-0012 §6, clarification): the address names no
 * export and carries no token, so it gives nobody else's. Without one, or without a recent sign-in
 * (ADR-0010 §6, clarification), it leads back to the page, which says what to do.
 */
export const GET: RequestHandler = async ({ locals, request }) => {
  const { flags, session } = locals;
  if (!flags['sign-in'] || !flags['account-page'] || !flags['data-export']) error(404);
  // Same-origin requests only (ADR-0017 §4). `none` is the person's own, such as from a bookmark;
  // a browser that doesn't say sends nothing.
  const from = request.headers.get('sec-fetch-site');
  if (from !== null && from !== 'same-origin' && from !== 'none') error(403);
  if (!session) redirect(303, '/sign-in');
  const context = await authContext();
  const { db, clock } = context;
  const recentSignIn = await signedInRecently(context, session);
  const result = await downloadDataExport({ db, clock, account: session.accountId, recentSignIn });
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
