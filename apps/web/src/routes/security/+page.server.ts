import {
  accountAddress,
  accountHasPassword,
  accountPasskeys,
  accountTwoFactor,
  changePassword,
  confirmAddingPasskey,
  confirmWithPassword,
  requestEmailChange,
  finishTwoFactor,
  offersTwoFactor,
  removePasskey,
  replaceRecoveryCodes,
  signedInDevices,
  signedInRecently,
  signOut,
  signOutDevice,
  signOutOtherDevices,
  startTwoFactor,
  turnOffTwoFactor,
  type Session,
  type TwoFactorSetup,
} from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { addingPasskeyCookie } from '#lib/server/adding-passkey.js';
import { authContext } from '#lib/server/auth.js';
import { factorFailed, factorOf, factorProblem } from '#lib/server/factor.js';
import { passkeysSession } from '#lib/server/passkeys.js';
import { qrCode } from '#lib/server/qr-code.js';
import type { Actions, PageServerLoad } from './$types';

/** The page exists while sign-in's flag is on (CODE-20), for whoever is signed in. */
function signedIn(locals: App.Locals): Session {
  if (!locals.flags['sign-in']) error(404);
  if (!locals.session) redirect(303, '/sign-in');
  return locals.session;
}

/**
 * Two-factor exists while signing in and two-factor are released (CODE-20). Turning it on, and new
 * recovery codes, aren't there either where the instance has no TOTP keys.
 */
function twoFactorSession(locals: App.Locals): Session {
  if (!locals.flags['sign-in'] || !locals.flags['two-factor']) error(404);
  if (!locals.session) error(401);
  return locals.session;
}

/** Setting a password exists while signing in and setting it here are released (CODE-20). */
function passwordSession(locals: App.Locals): Session {
  if (!locals.flags['sign-in'] || !locals.flags['password-change']) error(404);
  if (!locals.session) error(401);
  return locals.session;
}

/** Changing the address exists while signing in and changing it here are released (CODE-20). */
function emailSession(locals: App.Locals): Session {
  if (!locals.flags['sign-in'] || !locals.flags['email-change']) error(404);
  if (!locals.session) error(401);
  return locals.session;
}

/**
 * The session that confirms it's you, for what still asks for a sign-in in the last 10 minutes
 * (ADR-0010 §6): removing a member, deleting a profile, or a copy of the account's data.
 */
function confirmingSession(locals: App.Locals): Session {
  if (!locals.flags['sign-in']) error(404);
  if (!locals.session) error(401);
  return locals.session;
}

/** Whole days since `then`, so the page needs no time zone. */
const daysSince = (now: Temporal.Instant, then: Temporal.Instant) =>
  Math.floor(now.since(then).total('hours') / 24);

/** The account's passkeys as the page lists them, named after their device (ADR-0010 §2). */
const listed = (passkeys: Awaited<ReturnType<typeof accountPasskeys>>, now: Temporal.Instant) =>
  passkeys.map(({ addedAt, ...passkey }) => ({
    ...passkey,
    daysSinceAdded: daysSince(now, addedAt),
  }));

/** An authenticator app's setup as the page shows it: a QR code of its URI, and its key. */
const shown = ({ uri, key }: TwoFactorSetup) => ({ qr: qrCode(uri), key });

/** The pages that send someone here to confirm it's them, and come back after (ADR-0010 §6). */
const confirmingFor = ['remove-member', 'delete-profile', 'data-export'] as const;

export const load = (async ({ locals, url }) => {
  const session = signedIn(locals);
  const context = await authContext();
  const now = context.clock.now();
  const devices = await signedInDevices(context, session);
  const twoFactor = await accountTwoFactor(context, session);
  const offered = await offersTwoFactor(context);
  const owned = await accountPasskeys(context, session);
  const passkeys = locals.flags.passkeys ? listed(owned, now) : null;
  const changeable = await signedInRecently(context, session);
  const asked = url.searchParams.get('confirm');
  const confirmFor = confirmingFor.find((page) => page === asked) ?? null;
  // The address the account signs in with and gets its e-mails at (ADR-0010 §1, §2).
  const address =
    locals.flags['email-change'] || locals.flags['password-change']
      ? await accountAddress(context, session)
      : '';
  return {
    devices: devices.map(({ lastUsed, ...device }) => ({
      ...device,
      daysSinceUse: daysSince(now, lastUsed),
    })),
    passkeys,
    email: locals.flags['email-change'] ? { address } : null,
    // Whether the account has a password to change, or can add one (ADR-0010 §2), and the address
    // it signs in with, for password managers to save it under (UI-14).
    password: locals.flags['password-change']
      ? {
          set: await accountHasPassword(context, session),
          address,
        }
      : null,
    // Nothing about it for an account without a password, whose passkeys are two factors, nor where
    // the instance has no TOTP keys, unless it is on already (ADR-0017 §7).
    twoFactor: locals.flags['two-factor'] && (offered || twoFactor?.on) ? twoFactor : null,
    // Making new recovery codes takes those keys too.
    recoveryCodes: offered,
    // What the account can confirm a change with (ADR-0028 §3): its password, with a code while
    // two-factor is on, or one of its passkeys.
    factor: {
      password: twoFactor !== null,
      code: twoFactor?.on ?? false,
      passkey: owned.length > 0,
    },
    // Whether the sign-in is in the last 10 minutes; an older one confirms it's you first, with a
    // code too while two-factor is on, where a sign-in that recent is still asked for (ADR-0010 §6):
    // by the page that sent someone here. Changes of how the account signs in ask for a factor
    // instead (ADR-0028 §3).
    changeable,
    confirming: !changeable && confirmFor !== null,
    confirmFor,
    confirmWithCode: twoFactor?.on ?? false,
    // After confirming it's you, which starts a new session (ADR-0010 §6).
    confirmed: url.searchParams.has('confirmed'),
  };
}) satisfies PageServerLoad;

// The changes of the security page's devices and ways of signing in (ADR-0010 §2, §6, ADR-0018 §2).
export const actions = {
  signOut: async ({ locals, cookies }) => {
    const session = signedIn(locals);
    const cleared = await signOut(await authContext(), session);
    for (const cookie of cleared) cookies.set(cookie.name, cookie.value, cookie.options);
    redirect(303, '/sign-in');
  },
  signOutDevice: async ({ locals, request }) => {
    const session = signedIn(locals);
    const form = await request.formData();
    const result = await signOutDevice(await authContext(), session, {
      session: form.get('session'),
    });
    if (!result.ok) return fail(404, { done: result.error });
    return { done: 'signed-out' as const };
  },
  signOutOthers: async ({ locals }) => {
    const session = signedIn(locals);
    await signOutOtherDevices(await authContext(), session);
    return { done: 'signed-out-others' as const };
  },
  // Confirms it's you with your password, and a code while two-factor is on, for what still asks for
  // a sign-in in the last 10 minutes: removing a member, deleting a profile, or a copy of the
  // account's data (ADR-0010 §6). Neither ever comes back into the page (ADR-0011 §6, clarification).
  confirm: async ({ locals, request, cookies, getClientAddress, url }) => {
    const session = confirmingSession(locals);
    const context = await authContext();
    const form = await request.formData();
    const result = await confirmWithPassword(
      context,
      session,
      { password: form.get('password'), code: form.get('code') },
      { address: getClientAddress(), userAgent: request.headers.get('user-agent') },
    );
    if (result.ok) {
      for (const cookie of result.cookies) cookies.set(cookie.name, cookie.value, cookie.options);
      // A new session replaces this one, so the page loads again with it, saying what for.
      const confirmFor = confirmingFor.find((page) => page === url.searchParams.get('confirm'));
      redirect(
        303,
        confirmFor ? `/security?confirm=${confirmFor}&confirmed` : '/security?confirmed',
      );
    }
    if (result.error === 'wait') {
      const seconds = result.until.since(context.clock.now()).total('seconds');
      return fail(429, { confirm: result.error, seconds: Math.ceil(seconds) });
    }
    return fail(400, { confirm: result.error });
  },
  // Sends a link to a new address, with a factor (ADR-0028 §3), which changes the account's once it
  // is confirmed there (ADR-0010 §1, §2). The answer is the same whether or not the address has an
  // account, and so is the limit (ADR-0017 §5, clarification).
  email: async ({ locals, request, getClientAddress }) => {
    const session = emailSession(locals);
    const context = await authContext();
    const form = await request.formData();
    const typed = form.get('email');
    const factor = factorOf(form, request, getClientAddress());
    const result = await requestEmailChange(context, session, { email: typed }, factor);
    if (result.ok) return { email: 'sent' as const, to: result.email };
    const kept = typeof typed === 'string' ? typed : '';
    if (factorFailed(result)) {
      const { status, data } = factorProblem('email', result, context.clock.now());
      return fail(status, { ...data, typed: kept });
    }
    return fail(result.error === 'later' ? 429 : 400, { email: result.error, typed: kept });
  },
  // Sets a new password, or a first one, with a factor (ADR-0010 §2, ADR-0028 §3). It never comes
  // back into the page (ADR-0011 §6, clarification).
  password: async ({ locals, request, getClientAddress }) => {
    const session = passwordSession(locals);
    const context = await authContext();
    const form = await request.formData();
    const factor = factorOf(form, request, getClientAddress());
    const result = await changePassword(
      context,
      session,
      { password: form.get('password') },
      factor,
    );
    if (result.ok) return { password: 'saved' as const };
    if (factorFailed(result)) {
      const { status, data } = factorProblem('password', result, context.clock.now());
      return fail(status, data);
    }
    return fail(400, { password: result.error });
  },
  // Removes a passkey, with a factor (ADR-0028 §3). Without one, the page asks for it, for this
  // passkey.
  removePasskey: async ({ locals, request, getClientAddress }) => {
    const session = passkeysSession(locals);
    const context = await authContext();
    const form = await request.formData();
    const passkey = form.get('passkey');
    const factor = factorOf(form, request, getClientAddress());
    const result = await removePasskey(context, session, { passkey }, factor);
    if (result.ok) return { done: 'passkey-removed' as const };
    if (factorFailed(result)) {
      const { status, data } = factorProblem('remove-passkey', result, context.clock.now());
      return fail(status, { ...data, passkey: typeof passkey === 'string' ? passkey : '' });
    }
    // A head's last two factors, with the reason (ADR-0010 §3).
    if (result.error === 'head') return fail(403, { passkeys: result.error });
    return fail(404, { done: 'passkey-not-found' as const });
  },
  // Confirms adding a passkey with a factor (ADR-0028 §3): the browser then makes it, in this
  // browser and session, within five minutes. Without one, the page asks for it.
  addPasskey: async ({ locals, request, cookies, getClientAddress }) => {
    const session = passkeysSession(locals);
    const context = await authContext();
    const factor = factorOf(await request.formData(), request, getClientAddress());
    const result = await confirmAddingPasskey(context, session, factor);
    if (result.ok) {
      cookies.set(addingPasskeyCookie.name, result.token, addingPasskeyCookie.options);
      return { adding: true as const };
    }
    const { status, data } = factorProblem('add-passkey', result, context.clock.now());
    return fail(status, data);
  },
  // Starts turning two-factor on: the app's setup, for its first code (ADR-0010 §2). It asks for
  // no factor: finishing does (ADR-0028 §3).
  startTwoFactor: async ({ locals }) => {
    const session = twoFactorSession(locals);
    const result = await startTwoFactor(await authContext(), session);
    if (result.ok) return { twoFactor: 'setup' as const, setup: shown(result.setup) };
    if (result.error === 'not-offered') error(404);
    return fail(409, { twoFactor: result.error });
  },
  // Finishes it with a factor, the key this page showed and the app's first code, and shows the
  // recovery codes this once. The password and the codes don't come back into the page (ADR-0011 §6,
  // clarification, ADR-0028 §3); the key does, with the setup it belongs to.
  finishTwoFactor: async ({ locals, request, cookies, getClientAddress }) => {
    const session = twoFactorSession(locals);
    const context = await authContext();
    const form = await request.formData();
    const factor = factorOf(form, request, getClientAddress());
    const result = await finishTwoFactor(
      context,
      session,
      request.headers,
      { key: form.get('key'), code: form.get('code') },
      factor,
    );
    if (result.ok) {
      for (const cookie of result.cookies) cookies.set(cookie.name, cookie.value, cookie.options);
      // The page loads with the session that replaced this one.
      locals.session = result.session;
      return { twoFactor: 'on' as const, recoveryCodes: result.recoveryCodes };
    }
    if (factorFailed(result)) {
      const { status, data } = factorProblem('two-factor-on', result, context.clock.now());
      return fail(status, { ...data, setup: shown(result.setup) });
    }
    if (result.error === 'setup-code') {
      return fail(400, { twoFactor: 'incorrect' as const, setup: shown(result.setup) });
    }
    if (result.error === 'not-offered') error(404);
    return fail(409, { twoFactor: result.error });
  },
  // Turns two-factor off, with a factor (ADR-0028 §3); without one, the page asks for it.
  turnOffTwoFactor: async ({ locals, request, getClientAddress }) => {
    const session = twoFactorSession(locals);
    const context = await authContext();
    const factor = factorOf(await request.formData(), request, getClientAddress());
    const result = await turnOffTwoFactor(context, session, factor);
    if (result.ok) return { twoFactor: 'off' as const };
    if (factorFailed(result)) {
      const { status, data } = factorProblem('two-factor-off', result, context.clock.now());
      return fail(status, data);
    }
    // A head without a passkey, with the reason (ADR-0010 §3).
    return fail(403, { twoFactor: result.error });
  },
  // Makes new recovery codes, with a factor (ADR-0028 §3); without one, the page asks for it.
  newRecoveryCodes: async ({ locals, request, getClientAddress }) => {
    const session = twoFactorSession(locals);
    const context = await authContext();
    const factor = factorOf(await request.formData(), request, getClientAddress());
    const result = await replaceRecoveryCodes(context, session, factor);
    if (result.ok) return { twoFactor: 'new-codes' as const, recoveryCodes: result.recoveryCodes };
    if (factorFailed(result)) {
      const { status, data } = factorProblem('recovery-codes', result, context.clock.now());
      return fail(status, data);
    }
    if (result.error === 'not-offered') error(404);
    return fail(409, { twoFactor: result.error });
  },
} satisfies Actions;
