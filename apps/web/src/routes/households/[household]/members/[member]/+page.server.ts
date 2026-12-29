import {
  correctProfile,
  invite,
  revokeInvitation,
  viewMember,
  withdrawHeadProposal,
} from '@householdr/application';
import { error, fail, redirect } from '@sveltejs/kit';
import { m } from '#lib/paraglide/messages.js';
import { authContext } from '#lib/server/auth.js';
import { consentIn } from '#lib/server/consent.js';
import { memberInShort } from '#lib/server/member-in-short.js';
import { qrCode } from '#lib/server/qr-code.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the member opening the page; the guard has checked that they are one of
 * its members (ADR-0017 §2). The page exists only while onboarding's release flag is on, as the
 * household's page that leads to it (CODE-20).
 */
async function memberContext(locals: App.Locals) {
  if (!locals.flags.onboarding || !locals.membership) error(404);
  const { db, clock, queue, counterKey } = await authContext();
  const children = locals.flags['children-accounts'];
  return { db, clock, queue, counterKey, children, ...locals.membership };
}

/** All that whoever opens the page may do for the member (ADR-0049 §6), and only what it shows. */
export const load = (async ({ locals, params, url }) => {
  const context = await memberContext(locals);
  const result = await viewMember(context, { member: params.member });
  if (!result.ok) error(result.error === 'not-found' ? 404 : 403);
  const { household, member, own, correction, usualDays, invitableAgain, deletable } = result;
  const { accountToLink, device, firstRound } = result;
  return {
    ...{ household, own, usualDays, deletable, accountToLink, device, firstRound },
    member: memberInShort(member, context.clock.now()),
    correction: correction && {
      profile: correction.profile,
      details: correction.details,
      // Only where the other guardians are asked, once released: until then, saving is refused
      // (ADR-0029).
      others: correction.guarded && context.children ? { asked: correction.asked } : null,
    },
    headProposal: member.headProposal,
    proposable: member.proposable,
    removable: member.removable,
    // What the page about their account offers (ADR-0010 §5, §8).
    account: member.unlinkable ? { invitable: invitableAgain } : null,
    // Right after a head unlinked their account (ADR-0010 §5), or linked one (§9).
    unlinked: url.searchParams.has('unlinked'),
    linked: url.searchParams.has('linked'),
  };
}) satisfies PageServerLoad;

/** Whoever asks the other guardians, once released (CODE-20). */
const asker = (
  locals: App.Locals,
  { queue, counterKey }: Awaited<ReturnType<typeof memberContext>>,
) =>
  locals.flags['children-accounts'] && locals.session
    ? { asks: { queue, counterKey, account: locals.session.accountId } }
    : {};

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : '');

export const actions = {
  // Saves the corrections from the version the form was loaded with (ADR-0019 §5), or asks the
  // child's other guardians to agree to them; the page of what they decide then says so (ADR-0029).
  correct: async ({ locals, params, request }) => {
    const context = await memberContext(locals);
    const form = await request.formData();
    const { consent, consentText } = consentIn(form, m['profile.child-consent']);
    const values = {
      name: text(form.get('name')),
      role: text(form.get('role')),
      birthDate: text(form.get('birthDate')),
      consent,
      version: Number(form.get('version')),
    };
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
  // Makes the profile's invitation link, shown this once (ADR-0010 §5).
  invite: async ({ locals, params, url }) => {
    const result = await invite(await memberContext(locals), { member: params.member });
    if (result.ok) {
      const link = new URL(`/invitations/${result.token}`, url).href;
      // Drawn from plain values on the page, for a phone in the same room (ADR-0010 §5).
      return { link, qr: qrCode(link) };
    }
    if (result.error === 'not-allowed') error(403);
    return fail(result.error === 'later' ? 429 : 404, { notInvited: result.error });
  },
  // Revokes the profile's invitation link (ADR-0010 §5).
  revokeInvitation: async ({ locals, params }) => {
    const result = await revokeInvitation(await memberContext(locals), { member: params.member });
    if (!result.ok) error(403);
    return { revoked: true };
  },
  // A head withdraws the proposal the page showed, whichever head made it (ADR-0010 §3, clarification).
  withdrawHeadProposal: async ({ locals, params, request }) => {
    const context = await memberContext(locals);
    const proposal = (await request.formData()).get('proposal');
    const result = await withdrawHeadProposal(context, { proposal });
    if (!result.ok) error(403);
    // Someone who had accepted meanwhile is a head, whose page has nothing for another head, and
    // someone who left has none.
    const shown = await viewMember(context, { member: params.member });
    if (!shown.ok) redirect(303, `/households/${params.household}?answered`);
    return { withdrawn: true };
  },
} satisfies Actions;
