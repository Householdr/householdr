import {
  accountsToLink,
  childrenToSignIn,
  correctProfile,
  profileToCorrect,
} from '@householdr/application';
import { error, fail, redirect } from '@sveltejs/kit';
import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { authContext } from '#lib/server/auth.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the member correcting a profile; the guard has checked that they are
 * one of its members (ADR-0017 §2).
 */
async function correctingContext(locals: App.Locals) {
  if (!locals.membership) error(404);
  const { db, clock, queue, counterKey } = await authContext();
  return { db, clock, queue, counterKey, ...locals.membership };
}

/** The profile as it stands, with what whoever opens it may correct (ADR-0012 §6). */
export const load = (async ({ locals, params }) => {
  const context = await correctingContext(locals);
  const result = await profileToCorrect(context, { member: params.member });
  if (!result.ok) error(result.error === 'not-found' ? 404 : 403);
  const { household, profile, details, own, deletable } = result;
  // Whether the other guardians are asked, once released: until then, saving is refused (ADR-0029).
  const guarded = result.guarded && locals.flags['children-accounts'];
  // Whether a guardian can set up the child's own device from here (ADR-0010 §7).
  const { profiles, ofAge } =
    locals.flags['children-accounts'] && locals.session
      ? await childrenToSignIn(context, locals.session.accountId)
      : { profiles: [], ofAge: [] };
  // Whether they look after an account that can be linked to it instead (§9).
  const linkable =
    locals.flags['children-accounts'] &&
    (await accountsToLink({ ...context, recentSignIn: false }, { member: params.member }));
  const accountToLink = linkable && linkable.ok && linkable.children.length > 0;
  const isThisChild = ({ member }: { member: string }) => member === params.member;
  const deviceToSetUp = profiles.some(isThisChild);
  // Or why not: from the consent age, nobody makes an account for them (§9).
  const hasConsentAge = ofAge.some(isThisChild);
  return {
    ...{ household, profile, details, own, deletable, accountToLink, deviceToSetUp, hasConsentAge },
    ...{ guarded, asked: result.asked },
  };
}) satisfies PageServerLoad;

/** Whoever asks the other guardians, once released (CODE-20). */
const asker = (
  locals: App.Locals,
  { queue, counterKey }: Awaited<ReturnType<typeof correctingContext>>,
) =>
  locals.flags['children-accounts'] && locals.session
    ? { asks: { queue, counterKey, account: locals.session.accountId } }
    : {};

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : '');

export const actions = {
  // Saves the corrections from the version the form was loaded with (ADR-0019 §5), or asks the
  // child's other guardians to agree to them; the page of what they decide then says so (ADR-0029).
  default: async ({ locals, params, request }) => {
    const context = await correctingContext(locals);
    const form = await request.formData();
    const values = {
      name: text(form.get('name')),
      role: text(form.get('role')),
      birthDate: text(form.get('birthDate')),
      // A ticked checkbox sends `on`; one left empty sends nothing.
      consent: form.get('consent') === 'on',
      version: Number(form.get('version')),
    };
    // The sentence the page showed beside the box, never words the browser sends (ADR-0010 §9).
    const consentText = { text: m['household.child-consent'](), language: getLocale() };
    const result = await correctProfile(
      { ...context, consentText, ...(form.has('ask') && asker(locals, context)) },
      { member: params.member, ...values },
    );
    if (result.ok && result.asked) redirect(303, '/children?changed=request-asked');
    // Asking without a change asks nothing, and saves nothing.
    if (result.ok) return { saved: !form.has('ask') };
    if (result.error === 'not-found') error(404);
    if (result.error === 'not-allowed') error(403);
    // What was entered stays in the form (UI-10).
    if (result.error === 'invalid') return fail(400, { values, problems: result.problems });
    if (result.error === 'guarded') return fail(403, { values, guarded: true });
    if (result.error === 'later') return fail(429, { values, later: true });
    // The page, loaded again, says that something is asked already.
    if (result.error === 'asked-already') {
      redirect(303, `/households/${params.household}/members/${params.member}`);
    }
    // Their input stays, at the current version, so saving again keeps it (ADR-0019 §5).
    return fail(409, {
      values: { ...values, version: result.current.version },
      current: result.current,
    });
  },
} satisfies Actions;
