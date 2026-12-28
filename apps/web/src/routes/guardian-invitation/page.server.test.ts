import { accountOf, createHousehold, type JobQueue } from '@householdr/application';
import { keptConsents, managedTestAccount, recordingLogger } from '@householdr/application/testing';
import type { PasskeysContext, Session } from '@householdr/auth';
import {
  addTestChild,
  createTestAccount,
  passkeyInsteadOfPassword,
  startTestQueue,
  testSessionOf,
  testSignInContext,
} from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { m } from '#lib/paraglide/messages.js';
import { inLanguage } from '#lib/testing.js';
import { load as children } from '../children/+page.server';
import * as guardiansPage from '../children/[child]/guardians/+page.server';
import * as stepDownPage from '../children/[child]/step-down/+page.server';
import { GET } from '../guardian-invitations/[token]/+server';
import * as invitationPage from './+page.server';

// Inviting a co-guardian, accepting and stepping down in the app (ADR-0010 §9), against a real
// database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: PasskeysContext;
/** How many minutes later it is for the page, as after a sign-in that is no longer recent. */
let later = 0;
const clock = { now: () => Temporal.Now.instant().add({ minutes: later }) };
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(context) }));
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = { ...test.context, clock, queue, logger: recordingLogger() };
});
beforeEach(() => {
  later = 0;
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const released = { 'sign-in': true, 'children-accounts': true, 'two-factor': false };
let next = 0;

/** An adult signed in, with two factors unless said otherwise. */
const adult = async ({ twoFactor = true } = {}) => {
  const email = `invited-guardian-${String(++next)}@example.org`;
  const id = await createTestAccount(context.auth, { email, password: 'correct horse battery' });
  if (twoFactor) {
    await passkeyInsteadOfPassword(context, id);
  }
  const { session } = await testSessionOf(context.auth, id);
  // Signed in here, not from another device, which would have to be confirmed first.
  await context.db.$client.query('update auth.sessions set approved = false where id = $1', [
    session.id,
  ]);
  return session;
};

/** Mia, guarded by `guardian`, who is a head of Oak Road, where Mia is too. */
const mia = async ({ accountId }: Session) => {
  const { db } = context;
  const created = await createHousehold(
    { db, actor: { account: accountId, twoFactor: true }, account: await accountOf(db, accountId) },
    {
      ...{ name: 'Oak Road', headName: 'Robin', country: 'BE', timeZone: 'Europe/Brussels' },
      ...{ language: 'en', weekStartDay: 1, adult: true },
    },
  );
  if (!created.ok) throw new Error('No household');
  const { householdId } = created;
  return { child: await addTestChild(db, householdId, [accountId]), householdId };
};

const cookie = '__Host-householdr.guardian-invitation';

/** Someone's browser: its session and cookies, and what a route gives it, or the status or address. */
const browserOf = (session: Session | null, flags: Record<string, boolean> = released) => {
  const jar = new Map<string, string>();
  const cookies = {
    get: (name: string) => jar.get(name),
    set: (name: string, value: string) => jar.set(name, value),
    delete: (name: string) => jar.delete(name),
  };
  const given = async (
    route: (event: never) => unknown,
    params: Record<string, string> = {},
    fields: Record<string, string> = {},
  ) => {
    const body = new FormData();
    for (const [name, value] of Object.entries(fields)) body.set(name, value);
    const url = new URL('https://householdr.example.org/');
    const request = new Request(url, { method: 'POST', body });
    try {
      const event = { locals: { flags, session }, params, url, request, cookies };
      const result = await route(event as never);
      return isActionFailure(result) ? { status: result.status, data: result.data } : result;
    } catch (thrown) {
      if (isHttpError(thrown)) return thrown.status;
      if (isRedirect(thrown)) return thrown.location;
      throw thrown;
    }
  };
  return { jar, given };
};

const { invite, revoke } = guardiansPage.actions;
const accept = invitationPage.actions.default;
const stepDown = stepDownPage.actions.default;
/** The box ticked on a page in English. */
const ticked = { consent: 'on', 'shown-in': 'en' };

/** The token of the link `browser` makes for `child`. */
const tokenOf = async (browser: ReturnType<typeof browserOf>, child: string) => {
  const made = (await browser.given(invite, { child })) as { link: string };
  const [, token = ''] = /\/guardian-invitations\/([\w-]{43})$/.exec(made.link) ?? [];
  return token;
};

describe('a co-guardian', () => {
  it('opens the link, consents and guards the child; then the first one steps down', async () => {
    const [robin, alex] = [await adult(), await adult()];
    const { child, householdId } = await mia(robin);
    const theirs = browserOf(robin);
    expect(await theirs.given(guardiansPage.load, { child })).toEqual({
      ...{ name: 'Mia', guardians: [{ name: expect.any(String) as string, me: true }] },
      ...{ daysLeft: null, confirm: false },
    });
    expect(await theirs.given(stepDownPage.load, { child })).toMatchObject({ last: true });
    expect(await theirs.given(stepDown, { child })).toMatchObject({ status: 409 });
    const token = await tokenOf(theirs, child);
    expect(await theirs.given(guardiansPage.load, { child })).toMatchObject({ daysLeft: 7 });

    // Signed out, it doesn't say whose guardian it is about.
    const stranger = browserOf(null);
    expect(await stranger.given(GET, { token })).toBe('/guardian-invitation');
    expect(stranger.jar.get(cookie)).toBe(token);
    expect(await stranger.given(invitationPage.load)).toEqual({
      ...{ works: true, invitation: null, waitDays: null },
      ...{ twoFactorOffered: false, confirm: false },
    });
    expect(await stranger.given(accept)).toBe('/sign-in?next=guardian-invitation');

    const invited = browserOf(alex);
    await invited.given(GET, { token });
    // The child by name, and nothing else: no id, no household.
    expect(await invited.given(invitationPage.load)).toEqual({
      ...{ works: true, invitation: { child: 'Mia', problem: null } },
      ...{ waitDays: null, twoFactorOffered: false, confirm: false },
    });
    expect(await invited.given(accept)).toEqual({ status: 400, data: { consent: true } });
    // Nor from a page that doesn't say its language.
    expect(await invited.given(accept, {}, { consent: 'on' })).toBe(400);
    // They chose Dutch in another tab while this page was open in English.
    expect(await inLanguage('nl', () => invited.given(accept, {}, ticked))).toBe(
      '/children?changed=guardian-joined',
    );
    // The sentence that was on the page is kept, in its language (ADR-0010 §9).
    expect(await keptConsents(context.db, householdId)).toContainEqual(
      expect.objectContaining({
        language: 'en',
        text: m['approve-device.consent']({}, { locale: 'en' }),
      }),
    );
    expect(invited.jar.has(cookie)).toBe(false);
    const page = await invited.given(children);
    expect(page).toMatchObject({
      children: [{ id: child, households: [], guardians: [{}, {}] }],
    });
    expect(JSON.stringify(page)).not.toContain('Oak Road');

    expect(await theirs.given(stepDownPage.load, { child })).toMatchObject({ last: false });
    expect(await theirs.given(stepDown, { child })).toBe('/children?changed=guardian-left');
    expect(await theirs.given(children)).toMatchObject({ children: [] });
    expect(await theirs.given(guardiansPage.load, { child })).toBe(404);
    expect(await theirs.given(stepDownPage.load, { child })).toBe(404);
    // Sent twice.
    expect(await theirs.given(stepDown, { child })).toBe('/children');
  });

  it('finds a revoked link expired, and forgets it', async () => {
    const [robin, alex] = [await adult(), await adult()];
    const { child } = await mia(robin);
    const theirs = browserOf(robin);
    const token = await tokenOf(theirs, child);
    expect(await theirs.given(revoke, { child })).toEqual({ revoked: true });
    for (const session of [alex, null]) {
      const invited = browserOf(session);
      await invited.given(GET, { token });
      expect(await invited.given(invitationPage.load)).toMatchObject({ works: false });
      expect(invited.jar.has(cookie)).toBe(false);
    }
    const late = browserOf(alex);
    await late.given(GET, { token });
    expect(await late.given(accept, {}, ticked)).toBe('/guardian-invitation');
  });

  it('reads what is in the way first', async () => {
    const [robin, alex] = [await adult(), await adult({ twoFactor: false })];
    const { child } = await mia(robin);
    const token = await tokenOf(browserOf(robin), child);
    const invited = browserOf(alex);
    await invited.given(GET, { token });
    expect(await invited.given(invitationPage.load)).toMatchObject({
      ...{ invitation: { problem: 'two-factors' }, twoFactorOffered: false },
    });
    // Turning it on is offered once it is released (CODE-20, ADR-0037 §1).
    const offered = browserOf(alex, { ...released, 'two-factor': true });
    await offered.given(GET, { token });
    expect(await offered.given(invitationPage.load)).toMatchObject({ twoFactorOffered: true });
    expect(await invited.given(accept, {}, ticked)).toBe('/guardian-invitation');
    later = 11;
    const sam = browserOf(await adult());
    await sam.given(GET, { token });
    expect(await sam.given(invitationPage.load)).toMatchObject({ confirm: true });
    expect(await sam.given(accept, {}, ticked)).toBe('/guardian-invitation');
    const theirs = browserOf(robin);
    expect(await theirs.given(guardiansPage.load, { child })).toMatchObject({ confirm: true });
    expect(await theirs.given(invite, { child })).toBe(`/children/${child}/guardians`);
  });

  it('can stop without two factors, and finds the way there (ADR-0010 §9)', async () => {
    const [robin, pending] = [await adult(), await adult({ twoFactor: false })];
    const { child } = await mia(robin);
    const theirs = browserOf(pending);
    const guard = 'insert into auth.account_guardians (child_id, guardian_id) values ($1, $2)';
    await context.db.$client.query(guard, [child, pending.accountId]);
    // Their name and nothing more, and none with whom they are alone.
    const alone = await managedTestAccount(context.db, { guardians: [pending.accountId] });
    const page = await theirs.given(children);
    expect(page).toMatchObject({
      children: [],
      guards: true,
      canStop: [{ id: child, name: 'Mia' }],
    });
    expect(JSON.stringify(page)).not.toContain(alone);
    expect(await browserOf(robin).given(children)).toMatchObject({ canStop: [] });
    expect(await theirs.given(stepDown, { child })).toBe('/children?changed=guardian-left');
    expect(await theirs.given(children)).toMatchObject({ guards: true, canStop: [] });
  });

  it('is nobody else’s to invite, and not there before its release (TEST-4, CODE-20)', async () => {
    const robin = await adult();
    const { child } = await mia(robin);
    const other = browserOf(await adult());
    expect(await other.given(guardiansPage.load, { child })).toBe(404);
    expect(await other.given(stepDownPage.load, { child })).toBe(404);
    expect(await other.given(invite, { child })).toBe('/children');
    expect(await other.given(revoke, { child })).toBe('/children');
    expect(await other.given(stepDown, { child })).toBe('/children');
    const early = browserOf(robin, { ...released, 'children-accounts': false });
    const token = 'x'.repeat(43);
    for (const route of [guardiansPage.load, invite, revoke, stepDownPage.load, stepDown]) {
      expect(await early.given(route, { child })).toBe(404);
    }
    for (const route of [GET, invitationPage.load, accept]) {
      expect(await early.given(route, { token })).toBe(404);
    }
  });
});
