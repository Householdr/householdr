import {
  accountCode,
  guardianRequestsFor,
  managedChildrenOf,
  mayTakeOver,
  openTakeOver,
  sawTakeOverEnd,
} from '@householdr/application';
import {
  accountAddress,
  accountHasPassword,
  accountPasskeys,
  accountTwoFactor,
  approvedByGuardian,
  changePassword,
  confirmAddingPasskey,
  confirmWithPassword,
  endAccessKey,
  makeAccessKey,
  maxAccessKeys,
  seeAccessKeys,
  requestEmailChange,
  requestTakeOver,
  finishTwoFactor,
  mayApproveDevices,
  offersTwoFactor,
  recoveryCodesLeft,
  removePasskey,
  replaceRecoveryCodes,
  signedInDevices,
  signedInRecently,
  signOut,
  signOutDevice,
  signOutOtherDevices,
  startTwoFactor,
  stopTakeOver,
  turnOffTwoFactor,
  type Session,
  type TwoFactorSetup,
} from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { onTheWayBack } from '#lib/after-sign-in.js';
import { accessKeysFor } from '#lib/server/access-keys.js';
import { addingPasskeyCookie } from '#lib/server/adding-passkey.js';
import { allowsAssistants } from '#lib/server/assistant-addresses.js';
import { authContext } from '#lib/server/auth.js';
import { daysSince } from '#lib/server/days-since.js';
import { factorFailed, factorOf, factorProblem } from '#lib/server/factor.js';
import { hasCalendar } from '#lib/server/has-calendar.js';
import { passkeysSession } from '#lib/server/passkeys.js';
import { qrCode } from '#lib/server/qr-code.js';
import { sharesDevice } from '#lib/server/children-on-device.js';
import { recoveryWaitDays } from '#lib/server/recovery-wait.js';
import { reportContact } from '#lib/server/report-contact.js';
import { becomesOwn, takenOverOf, takesOver } from '#lib/server/take-over.js';
import type { Actions, PageServerLoad } from './$types';

/** The page exists while sign-in's flag is on (CODE-20), for whoever is signed in. */
function signedIn(locals: App.Locals): Session {
  if (!locals.flags['sign-in']) error(404);
  if (!locals.session) redirect(303, '/sign-in');
  return locals.session;
}

/**
 * Two-factor exists while signing in and two-factor are released (CODE-20). Turning it on isn't
 * there either where the instance has no TOTP keys.
 */
function twoFactorSession(locals: App.Locals): Session {
  if (!locals.flags['sign-in'] || !locals.flags['two-factor']) error(404);
  if (!locals.session) error(401);
  return locals.session;
}

/**
 * The session that sets a password or changes the address (ADR-0010 §2), makes new recovery codes
 * (ADR-0030 §1), or confirms it's you, for what still asks for a sign-in in the last 10 minutes
 * (ADR-0010 §6): removing a member, deleting a profile or the account, approving a device, or a copy
 * of the account's data.
 */
function formSession(locals: App.Locals): Session {
  if (!locals.flags['sign-in']) error(404);
  if (!locals.session) error(401);
  return locals.session;
}

/** Access keys exist while their flag is on (ADR-0025, CODE-20), for whoever is signed in. */
function keysSession(locals: App.Locals): Session {
  if (!locals.flags['access-keys']) error(404);
  return formSession(locals);
}

/** The account's passkeys as the page lists them, named after their device (ADR-0010 §2). */
const listed = (passkeys: Awaited<ReturnType<typeof accountPasskeys>>, now: Temporal.Instant) =>
  passkeys.map(({ addedAt, ...passkey }) => ({
    ...passkey,
    daysSinceAdded: daysSince(now, addedAt),
  }));

/** An authenticator app's setup as the page shows it: a QR code of its URI, and its key. */
const shown = ({ uri, key }: TwoFactorSetup) => ({ qr: qrCode(uri), key });

/** The pages that send someone here to confirm it's them, and come back after (ADR-0010 §6). */
const confirmingFor = [
  'remove-member',
  'delete-profile',
  'data-export',
  'calendar-address',
  'access-key',
  'approve-device',
  'head-role',
  'unlink-account',
  'delete-account',
  'delete-child-account',
  'child-request',
  'delete-household',
] as const;

export const load = (async ({ cookies, locals, url }) => {
  const session = signedIn(locals);
  const context = await authContext();
  const now = context.clock.now();
  const devices = await signedInDevices(context, session);
  const twoFactor = await accountTwoFactor(context, session);
  const offered = locals.flags['two-factor'] && (await offersTwoFactor(context));
  const owned = await accountPasskeys(context, session);
  const passkeys = locals.flags.passkeys ? listed(owned, now) : null;
  const changeable = await signedInRecently(context, session);
  const asked = url.searchParams.get('confirm');
  const confirmFor = confirmingFor.find((page) => page === asked) ?? null;
  // The address the account signs in with and gets its e-mails at (ADR-0010 §1, §2).
  const address = await accountAddress(context, session);
  const takingOver = await takesOver(locals, context, session);
  const own = await becomesOwn(locals);
  const mayApprove = await mayApproveDevices(context, session);
  // Whether there is something to decide with a child's other guardians (ADR-0029).
  const decides = async () => {
    const { requests, held } = await guardianRequestsFor(context, session.accountId);
    return held || requests.length > 0;
  };
  const keys = await accessKeysFor(locals);
  return {
    // While changes wait after a recovery with a code (ADR-0030 §2).
    waitDays: await recoveryWaitDays(locals),
    devices: devices.map(({ lastUsed, ...device }) => ({
      ...device,
      daysSinceUse: daysSince(now, lastUsed),
    })),
    // Signing out all other devices ends its address too (ADR-0041 §2).
    hasCalendar: await hasCalendar(locals),
    // The keys for their own tools; null for a child, or while they are off (ADR-0025 §2, §3).
    keys: keys && {
      list: keys,
      max: maxAccessKeys,
      allows: allowsAssistants(locals),
      addresses: {
        assistant: new URL('/mcp', url.origin).href,
        tool: new URL('/api/v1', url.origin).href,
      },
    },
    passkeys,
    // A managed account's guardians approve its devices (ADR-0010 §7).
    mayApprove,
    // Who can't come back with a password after signing out here, and is told so: a child, or someone
    // who turned 18 with an account that is still managed (§7).
    signingOut: mayApprove
      ? null
      : (await mayTakeOver(context, session.accountId)) === 'adult'
        ? ('adult' as const)
        : ('child' as const),
    // Whether other children can open the account on this device (§7, clarification).
    shares: await sharesDevice({ cookies, locals }),
    // Whether they guard children with an account, whose devices have a page of their own, which
    // also shows what guardians decide together, and whatever is released, who takes theirs over.
    guards: locals.flags['children-accounts']
      ? (await managedChildrenOf(context, session.accountId)).length > 0 || (await decides())
      : (await takenOverOf(context, session.accountId)).length > 0,
    // Whether the account has a password to change, or can add one (ADR-0010 §2), and the address
    // it signs in with, for password managers to save it under (UI-14); no address of a managed
    // account, which has neither (§7).
    password: { set: await accountHasPassword(context, session), address },
    // A child of the consent age makes the account their own (§7), and says it's them with a passkey,
    // unless a guardian approved this device just now. So does someone who turned 18.
    // While they do, the day it happens and a way to stop it instead (ADR-0043 §2).
    becomesOwn: own,
    takeOver:
      own === null && takingOver
        ? { by: takingOver, approved: await approvedByGuardian(context, session) }
        : null,
    // Whom a child writes to if that worries them (ADR-0043 §1).
    contact: reportContact(),
    // Nothing about it for an account without a password, whose passkeys are two factors, nor where
    // the instance has no TOTP keys, unless it is on already (ADR-0017 §7).
    twoFactor: locals.flags['two-factor'] && (offered || twoFactor?.on) ? twoFactor : null,
    // Without it, heads and guardians with a password can't do what only they can (ADR-0037).
    twoFactorOffered: offered,
    // How many are left (ADR-0030 §1).
    recoveryCodesLeft: await recoveryCodesLeft(context, session),
    // What the account can confirm a change with (ADR-0028 §3): its password, with the code that
    // takes (ADR-0037 §1), or one of its passkeys.
    factor: {
      password: twoFactor !== null,
      code: await accountCode(context.db, session.accountId),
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
  // a sign-in in the last 10 minutes: removing a member, deleting a profile or the account, or a copy
  // of its data (ADR-0010 §6). Neither ever comes back into the page (ADR-0011 §6, clarification).
  confirm: async ({ locals, request, cookies, getClientAddress, url }) => {
    const session = formSession(locals);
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
        confirmFor
          ? onTheWayBack(`/security?confirm=${confirmFor}&confirmed`, url)
          : '/security?confirmed',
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
    const session = formSession(locals);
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
  // Sends a link to the address a child takes the account over with (ADR-0010 §7), with the same
  // answer for any address, as a change of it.
  takeOver: async ({ locals, request, getClientAddress }) => {
    const session = formSession(locals);
    const context = await authContext();
    if (!(await takesOver(locals, context, session))) error(403);
    const form = await request.formData();
    const typed = form.get('email');
    const factor = factorOf(form, request, getClientAddress());
    const result = await requestTakeOver(context, session, { email: typed }, factor);
    if (result.ok) return { takeOver: 'sent' as const, to: result.email };
    const kept = typeof typed === 'string' ? typed : '';
    if (factorFailed(result)) {
      const { status, data } = factorProblem('take-over', result, context.clock.now());
      return fail(status, { ...data, typed: kept });
    }
    return fail(result.error === 'later' ? 429 : 400, { takeOver: result.error, typed: kept });
  },
  // Stops it, which needs no more than being signed in (ADR-0043 §2). Once it was checked, only the
  // link at the new address does, which the page says then.
  stopTakeOver: async ({ locals }) => {
    const session = formSession(locals);
    const context = await authContext();
    if (await stopTakeOver(context, session)) return { takeOver: 'stopped' as const };
    const open = await openTakeOver(context.db, session.accountId);
    return { takeOver: open ? ('only-link' as const) : ('not-open' as const) };
  },
  // The child has seen, on whatever page, that it ended (ADR-0043 §4).
  sawTakeOverEnd: async ({ locals }) => {
    await sawTakeOverEnd(await authContext(), formSession(locals).accountId);
  },
  // Sets a new password, or a first one, with a factor (ADR-0010 §2, ADR-0028 §3). It never comes
  // back into the page (ADR-0011 §6, clarification).
  password: async ({ locals, request, getClientAddress }) => {
    const session = formSession(locals);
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
    if (result.error === 'recovery-wait') return fail(403, { twoFactor: result.error });
    return fail(409, { twoFactor: result.error });
  },
  // Finishes it with a factor, the key this page showed and the app's first code. The password and
  // the codes don't come back into the page (ADR-0011 §6, clarification, ADR-0028 §3); the key
  // does, with the setup it belongs to.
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
      return { twoFactor: 'on' as const };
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
  // Makes new recovery codes, shown this once, with a factor (ADR-0028 §3, ADR-0030 §1); without
  // one, the page asks for it.
  newRecoveryCodes: async ({ locals, request, getClientAddress }) => {
    const session = formSession(locals);
    const context = await authContext();
    const factor = factorOf(await request.formData(), request, getClientAddress());
    const result = await replaceRecoveryCodes(context, session, factor);
    if (result.ok) return { recoveryCodes: result.recoveryCodes };
    const { status, data } = factorProblem('recovery-codes', result, context.clock.now());
    return fail(status, data);
  },
  // Makes an access key for one of their own tools, which the page shows this once (ADR-0025 §2).
  makeKey: async ({ locals, request }) => {
    const session = keysSession(locals);
    const form = await request.formData();
    const [typed, mayMark] = [form.get('name'), form.get('mayMark') === 'on'];
    const result = await makeAccessKey(await authContext(), session, { name: typed, mayMark });
    if (result.ok) return { key: { secret: result.secret } };
    if (result.error === 'not-allowed') error(403);
    // The page then asks to confirm it's them, or says how long it waits, or that there are enough.
    if (result.error === 'not-recent') redirect(303, '/security?confirm=access-key');
    if (result.error === 'recovery-wait' || result.error === 'too-many') redirect(303, '/security');
    const name = typeof typed === 'string' ? typed : '';
    return fail(result.error === 'later' ? 429 : 400, {
      key: { problem: result.error, name, mayMark },
    });
  },
  endKey: async ({ locals, request }) => {
    const session = keysSession(locals);
    const form = await request.formData();
    // One that isn't there any more has ended too.
    const result = await endAccessKey(await authContext(), session, { key: form.get('key') });
    return { key: { ended: true, connection: result.ok ? result.connection : null } };
  },
  // From the notice on every page: this device doesn't tell of these keys again (ADR-0025 §2).
  seeKeys: async ({ locals, request }) => {
    const session = keysSession(locals);
    const keys = (await request.formData()).getAll('key');
    const result = await seeAccessKeys(await authContext(), session, { keys });
    if (!result.ok) error(400);
    return { done: 'keys-seen' as const };
  },
} satisfies Actions;
