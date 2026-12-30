import { accountCode, accountHouseholdList } from '@householdr/application';
import {
  accessKeysOf,
  accountHasPassword,
  accountLabel,
  accountPasskeys,
  allowAssistant,
  assistantAnswer,
  maxAccessKeys,
  signOut,
  type AuthorizationRequest,
  type Session,
} from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import {
  asked,
  assistantAsking,
  backToAssistant,
  notAllowed,
  signInToAllow,
} from '#lib/server/allowing.js';
import { allowsAssistants } from '#lib/server/assistant-addresses.js';
import { authContext } from '#lib/server/auth.js';
import { factorFailed, factorOf, factorProblem } from '#lib/server/factor.js';
import { recoveryWaitDays } from '#lib/server/recovery-wait.js';
import type { Actions, PageServerLoad } from './$types';

/** The page exists while someone can sign in and connect an assistant (CODE-20). */
function needsAllowing(locals: App.Locals) {
  if (!locals.flags['sign-in'] || !allowsAssistants(locals)) error(404);
}

/**
 * Why the account of `session` can't allow it, before anything is asked of them: it is a child's (§3),
 * or has as many keys and connections as it can, of which one with this assistant doesn't count. Also
 * whether it has one with this assistant, which allowing it replaces (§1).
 */
async function keysBeside(session: Session, { assistant }: AuthorizationRequest) {
  const keys = await accessKeysOf(await authContext(), session);
  if (keys === null) return { hindrance: 'child' as const, already: false };
  const others = keys.filter((key) => key.assistant !== assistant.id);
  return {
    hindrance: others.length >= maxAccessKeys ? ('too-many' as const) : null,
    already: others.length < keys.length,
  };
}

/** What an assistant asks of whoever is signed in, who signs in first otherwise (ADR-0053 §3). */
export const load = (async ({ cookies, locals, url }) => {
  needsAllowing(locals);
  const request = assistantAsking({ cookies, url });
  if (!request) return { asking: null };
  const { session } = locals;
  if (!session) signInToAllow(cookies, request);
  const context = await authContext();
  const { name, company, returnTo } = request.assistant;
  const households = await accountHouseholdList(context, session.accountId);
  return {
    asking: {
      ...{ assistant: name, company, max: maxAccessKeys },
      /** What the page's forms carry, for the server to check all of it again. */
      fields: asked(request),
      returnsTo: new URL(returnTo).host,
      back: notAllowed(request, url.origin),
      account: await accountLabel(context, session),
      // A child's account, once signed out, needs a guardian to sign in again (ADR-0010 §7).
      managed: session.managed,
      households: households.map((household) => household.name),
      ...(await keysBeside(session, request)),
      waitDays: await recoveryWaitDays(locals),
      factor: {
        password: await accountHasPassword(context, session),
        code: await accountCode(context.db, session.accountId),
        passkey: (await accountPasskeys(context, session)).length > 0,
      },
    },
  };
}) satisfies PageServerLoad;

export const actions = {
  // Connects the assistant to the account, and goes back to it with a code.
  allow: async ({ cookies, locals, request, url, getClientAddress }) => {
    needsAllowing(locals);
    const asking = assistantAsking({ cookies, url });
    if (!asking) return fail(400, { problem: 'unknown-app' as const });
    const { session } = locals;
    if (!session) signInToAllow(cookies, asking);
    const context = await authContext();
    const form = await request.formData();
    const input = { mayMark: form.get('mayMark') === 'on' };
    // Before the factor, so that no recovery code is used for nothing.
    if ((await keysBeside(session, asking)).hindrance === 'too-many') {
      return fail(409, { problem: 'too-many' as const, ...input });
    }
    const factor = factorOf(form, request, getClientAddress());
    const result = await allowAssistant(context, session, asking, input, factor);
    if (result.ok) backToAssistant(assistantAnswer(asking, { code: result.code }, url.origin));
    if (factorFailed(result)) {
      const { status, data } = factorProblem('assistant', result, context.clock.now());
      return fail(status, { ...data, ...input });
    }
    return fail(result.error === 'later' ? 429 : 409, { problem: result.error, ...input });
  },
  // Signs out of this account, to sign in to another and come back.
  other: async ({ cookies, locals, url }) => {
    needsAllowing(locals);
    const asking = assistantAsking({ cookies, url });
    if (!asking) redirect(303, '/allow');
    if (locals.session) {
      const cleared = await signOut(await authContext(), locals.session);
      for (const cookie of cleared) cookies.set(cookie.name, cookie.value, cookie.options);
    }
    signInToAllow(cookies, asking);
  },
} satisfies Actions;
