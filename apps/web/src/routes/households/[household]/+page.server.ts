import {
  addAdult,
  addChild,
  answerHeadProposal,
  answerHeadRole,
  firstRounds,
  invite,
  livesAlone,
  revokeInvitation,
  viewFormerMembers,
  viewHousehold,
  whatsNewFor,
  withdrawHeadProposal,
  type ChangeType,
} from '@householdr/application';
import { offersTwoFactor } from '@householdr/auth';
import { error, fail } from '@sveltejs/kit';
import { m } from '#lib/paraglide/messages.js';
import { authContext } from '#lib/server/auth.js';
import { consentIn } from '#lib/server/consent.js';
import { privacyPolicy } from '#lib/server/privacy-policy.js';
import { qrCode } from '#lib/server/qr-code.js';
import { daysUntil, recoveryWaitDays } from '#lib/server/recovery-wait.js';
import { newestOf, whatsNewEntries } from '#lib/server/whats-new.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the member opening it; the guard has checked that they are one
 * (ADR-0017 §2). The page exists only while onboarding's release flag is on (CODE-20).
 */
async function householdContext(locals: App.Locals) {
  if (!locals.flags.onboarding || !locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/** The profile a form is about, as sent. */
const memberIn = async (request: Request) => {
  const member = (await request.formData()).get('member');
  return typeof member === 'string' ? member : '';
};

/**
 * The household's name and its members, and what the member opening it may do there. Right after
 * a head started it on the week start day, which sends them here, when its first plan comes
 * (ADR-0007 §3).
 */
export const load = (async ({ locals, url, cookies }) => {
  const context = await householdContext(locals);
  const children = locals.flags['children-accounts'];
  const result = await viewHousehold({ ...context, children });
  if (!result.ok) error(403);
  const now = context.clock.now();
  const { firstPlan } = result;
  // The first round of the comparison game: their own until they finish or skip it, and those of
  // children without an account, for heads (ADR-0007 §4).
  const rounds = await firstRounds(context);
  return {
    name: result.name,
    live: ['household'] satisfies ChangeType[],
    members: result.members.map(({ invitationExpiresAt, ...member }) => ({
      ...member,
      firstRound: rounds.children.find(({ child }) => child === member.id) ?? null,
      invitationDaysLeft: invitationExpiresAt ? daysUntil(now, invitationExpiresAt) : null,
    })),
    // Alone, there is no balances page to list them, from where a head deletes a profile (ADR-0036 §2,
    // ADR-0012 §6).
    former: (await livesAlone(context)) ? await viewFormerMembers(context) : [],
    mayAddMembers: result.mayAddMembers,
    // For a head to pass on to whom they add (ADR-0012 §9, clarification).
    privacy: privacyPolicy(),
    mayLeave: result.mayLeave,
    mayChangeSettings: result.mayChangeSettings,
    mayStart: result.mayStart,
    hasTasks: result.hasTasks,
    // Whether they approve what children did, once there is a child and something can be done.
    mayApprove:
      locals.flags['child-approval'] &&
      result.mayChangeSettings &&
      !result.mayStart &&
      result.members.some(({ role }) => role === 'child'),
    namedHead: result.namedHead,
    askedAsHead: result.askedAsHead,
    deletion: result.deletion,
    mayStepDown: result.mayStepDown,
    needsTwoFactors: result.needsTwoFactors,
    // A head's powers wait after a recovery with a code (ADR-0030 §2).
    waitDays: await recoveryWaitDays(locals),
    // Without it, a head with a password can't do what heads do (ADR-0037, CODE-20).
    twoFactorOffered: locals.flags['two-factor'] && (await offersTwoFactor(await authContext())),
    started:
      url.searchParams.has('started') && firstPlan
        ? {
            week: firstPlan.week.toString(),
            draftAt: firstPlan.draftAt.epochMilliseconds,
            publishAt: firstPlan.publishAt.epochMilliseconds,
            timeZone: firstPlan.publishAt.timeZoneId,
          }
        : null,
    // Right after a head removed a member, who isn't named (ADR-0018 §2, clarification).
    removed: url.searchParams.has('removed'),
    // Right after a head deleted a former member's profile from this page (ADR-0012 §6).
    deleted: url.searchParams.has('deleted'),
    // Right after a head unlinked a member's account (ADR-0010 §5).
    unlinked: url.searchParams.has('unlinked'),
    // Right after a head linked a child's account (ADR-0010 §9).
    linked: url.searchParams.has('linked'),
    // Right after a head asked a member to become head, or stepped down (ADR-0018 §4).
    proposed: url.searchParams.has('proposed'),
    steppedDown: url.searchParams.has('stepped-down'),
    // Right after a head restored it (ADR-0012 §6).
    restored: url.searchParams.has('restored'),
    you: context.member.id,
    firstRound: rounds.offered,
    // Null for a child, and without entries: the page then has no link to them (ADR-0032).
    whatsNew:
      locals.session &&
      (await whatsNewFor(
        { db: context.db, account: locals.session.accountId },
        newestOf(whatsNewEntries(cookies)),
      )),
  };
}) satisfies PageServerLoad;

export const actions = {
  // A member the last head named head takes it on or declines it (ADR-0018 §2, clarification).
  answerHeadRole: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const answer = (await request.formData()).get('answer');
    const result = await answerHeadRole(context, { answer });
    if (result.ok) return { answered: answer === 'decline' ? 'declined' : 'took on' };
    if (result.error === 'not-allowed') error(403);
    return fail(result.error === 'invalid' ? 400 : 409, { headProblem: result.error });
  },
  // An adult asked to become head accepts or declines (ADR-0010 §3, clarification).
  answerHeadProposal: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const [proposal, answer] = [form.get('proposal'), form.get('answer')];
    const result = await answerHeadProposal(context, { proposal, answer });
    if (result.ok) return { proposal: answer === 'accept' ? 'accepted' : 'declined' } as const;
    return fail(result.error === 'invalid' ? 400 : 409, { proposal: result.error });
  },
  // A head withdraws a proposal, whichever head made it (ADR-0010 §3, clarification).
  withdrawHeadProposal: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const [proposal, member] = [form.get('proposal'), form.get('member')];
    const result = await withdrawHeadProposal(context, { proposal });
    if (!result.ok) error(403);
    return { withdrawn: typeof member === 'string' ? member : '' };
  },
  // Adds an adult's profile (ADR-0007 §1, §2); the page then asks to let them know (ADR-0012 §9).
  addAdult: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const name = (await request.formData()).get('name');
    const result = await addAdult(context, { name });
    if (result.ok) return { added: result.name };
    if (result.error === 'not-allowed') error(403);
    // The name stays in the form (UI-10).
    return fail(400, { invalid: true, name: typeof name === 'string' ? name : '' });
  },
  // Makes a profile's invitation link, shown this once (ADR-0010 §5).
  invite: async ({ locals, request, url }) => {
    const context = await householdContext(locals);
    const { counterKey } = await authContext();
    const children = locals.flags['children-accounts'];
    const member = await memberIn(request);
    const result = await invite({ ...context, counterKey, children }, { member });
    if (result.ok) {
      const link = new URL(`/invitations/${result.token}`, url).href;
      // Drawn from plain values on the page, for a phone in the same room (ADR-0010 §5).
      return { invited: member, link, qr: qrCode(link) };
    }
    if (result.error === 'not-allowed') error(403);
    return fail(result.error === 'later' ? 429 : 404, { notInvited: result.error });
  },
  // Revokes a profile's invitation link (ADR-0010 §5).
  revokeInvitation: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const member = await memberIn(request);
    const result = await revokeInvitation(context, { member });
    if (!result.ok) error(403);
    return { revoked: member };
  },
  // Adds a child's profile, once the head confirms their parental responsibility (ADR-0007 §2,
  // ADR-0039 §2).
  addChild: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const [name, birthDate] = [form.get('name'), form.get('birthDate')];
    const { consent, consentText } = consentIn(form, m['household.child-consent']);
    const result = await addChild({ ...context, consentText }, { name, birthDate, consent });
    if (result.ok) return { addedChild: result.name };
    if (result.error === 'not-allowed') error(403);
    // What was entered stays in the form (UI-10).
    const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : '');
    return fail(400, {
      child: { problems: result.problems, name: text(name), birthDate: text(birthDate), consent },
    });
  },
} satisfies Actions;
