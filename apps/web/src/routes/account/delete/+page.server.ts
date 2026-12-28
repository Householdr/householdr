import {
  accountDeletionOf,
  dataExportOf,
  deleteAccount,
  formerHouseholdsOf,
  showsAgain,
} from '@householdr/application';
import { holdForDeletion, signedInRecently, signOut, type Session } from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { flagsOf } from '#lib/server/flags-of.js';
import { recoveryWaitDays } from '#lib/server/recovery-wait.js';
import type { Actions, PageServerLoad } from './$types';

/** The page exists while signing in does (CODE-20), for whoever is signed in. */
function signedIn(locals: App.Locals): Session {
  if (!locals.flags['sign-in']) error(404);
  if (!locals.session) redirect(303, '/sign-in');
  return locals.session;
}

/** What deleting the account signed in needs (ADR-0010 §6, §10). */
async function deletionContext(locals: App.Locals, session: Session) {
  const { db, clock, queue } = await authContext();
  return {
    db,
    clock,
    queue,
    flags: flagsOf(locals),
    account: session.accountId,
    recentSignIn: await signedInRecently({ db, clock }, session),
    holdAccount: (tx: Parameters<typeof holdForDeletion>[0]) => holdForDeletion(tx, session),
  };
}

/** What deleting the account does, said before it is done (ADR-0010 §10, clarification). */
export const load = (async ({ locals }) => {
  const context = await deletionContext(locals, signedIn(locals));
  const result = await accountDeletionOf(context);
  if (!result.ok) error(403);
  const { households, profiles, children, agreed, confirm, expected } = result;
  // The choice made for each household left before is changed on the account page (ADR-0018 §2).
  const former = await formerHouseholdsOf(context);
  const dataExport = await dataExportOf(context);
  return {
    households,
    profiles,
    children,
    agreed,
    confirm,
    expected,
    waitDays: await recoveryWaitDays(locals),
    leftBefore: former.ok && former.households.length > 0,
    // One being made, or not downloaded yet, which goes with the account.
    exportWaits:
      dataExport.ok && (dataExport.state === 'preparing' || dataExport.state === 'ready'),
  };
}) satisfies PageServerLoad;

/** A field as sent, if it was. */
const sent = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : undefined);

export const actions = {
  // Deletes the account, then to the sign-in page, which says so.
  default: async ({ locals, request, cookies }) => {
    const session = signedIn(locals);
    const form = await request.formData();
    const [shownAs, expected] = [sent(form.get('shownAs')), sent(form.get('expected'))];
    // How often the page was shown again because something had changed.
    const before = Math.trunc(Number(sent(form.get('shownAgain')) ?? 0));
    const shownAgain = before > 0 ? before : 0;
    const input = { shownAs, expected, shownAgain };
    const result = await deleteAccount(await deletionContext(locals, session), input);
    if (result.ok) {
      const cleared = await signOut(await authContext(), session);
      for (const cookie of cleared) cookies.set(cookie.name, cookie.value, cookie.options);
      redirect(303, '/sign-in?account=deleted');
    }
    // A managed account is its guardians' to delete, whom the others are for.
    if (
      result.error === 'not-allowed' ||
      result.error === 'guarded' ||
      result.error === 'suspended' ||
      result.error === 'taking-over'
    ) {
      error(403);
    }
    if (result.error === 'signed-out') redirect(303, '/sign-in');
    // An old sign-in: the page asks to confirm it is them first (ADR-0010 §6).
    if (result.error === 'not-recent') redirect(303, '/account/delete');
    // After a recovery with a code, the page says from when it works (ADR-0030 §2).
    if (result.error === 'recovery-wait') redirect(303, '/account/delete');
    // The choice stays chosen (UI-10).
    const again = result.error === 'changed' ? shownAgain + 1 : shownAgain;
    return fail(result.error === 'invalid' ? 400 : 409, {
      problem: result.error,
      shownAs: shownAs ?? null,
      shownAgain: again,
      last: again >= showsAgain,
    });
  },
} satisfies Actions;
