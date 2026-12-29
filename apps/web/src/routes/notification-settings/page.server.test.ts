import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { managedTestAccount } from '@householdr/application/testing';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The notification settings page maps the account's preferences to the page and its form to the
// use case (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const on = { 'sign-in': true };

/** A signed-in account of its own. */
const signedIn = async () => {
  const accountId = await createTestAccount(test.context.auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  return { id: 'a-session', accountId, culture: 'en-BE' };
};

/** What the route does, or the status or redirect it ends in. */
const outcome = async <T>(work: () => Promise<T>) => {
  try {
    return await work();
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return thrown.location;
    throw thrown;
  }
};

const opened = (locals: object) =>
  outcome(() =>
    load({ locals, cookies: { get: () => undefined } } as unknown as Parameters<typeof load>[0]),
  );

const saved = (locals: object, fields: Record<string, string>) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  const request = new Request('https://householdr.example.org/notification-settings', {
    method: 'POST',
    body,
  });
  return outcome(() =>
    actions.save({ locals, request } as unknown as Parameters<typeof actions.save>[0]),
  );
};

/** What the form sends, at version `version`. */
const form = (version: string) => ({
  'plan.published': 'email',
  reminders: 'app',
  'daily-overview': 'push',
  'plan.changed': 'app',
  swaps: 'push-and-email',
  'plan.drafted': 'app',
  approvals: 'app',
  head: 'push',
  'came-of-age': 'app',
  quietStart: '22:00',
  quietEnd: '06:30',
  overviewAt: '07:15',
  emailFallback: 'on',
  version,
});

describe('the notification settings page (ADR-0014 §3)', () => {
  it('shows the defaults, saves the form, and shows what was saved', async () => {
    const locals = { flags: on, session: await signedIn() };
    expect(await opened(locals)).toEqual({
      preferences: {
        'plan.published': 'push',
        reminders: 'push',
        'daily-overview': 'app',
        'plan.changed': 'push',
        swaps: 'push',
        'plan.drafted': 'push',
        approvals: 'push',
        head: 'push',
        'came-of-age': 'push',
        quietStart: '21:30',
        quietEnd: '07:30',
        overviewAt: '07:30',
        emailFallback: true,
        weekSummary: false,
        version: 0,
      },
      // No reminders, as `on` leaves their switch out.
      offered: ['plan.published', 'plan.changed', 'swaps', 'plan.drafted', 'head', 'came-of-age'],
      // No push on an instance without a VAPID key (ADR-0014 §7, clarification).
      shares: false,
      needsAddress: false,
      push: null,
    });
    expect(await saved(locals, form('0'))).toEqual({ saved: true });
    // An unticked box sends nothing, which turns the fallback off.
    const unticked = Object.entries(form('1')).filter(([key]) => key !== 'emailFallback');
    expect(await saved(locals, Object.fromEntries(unticked))).toEqual({ saved: true });
    expect(await opened(locals)).toEqual({
      preferences: {
        'plan.published': 'email',
        reminders: 'app',
        'daily-overview': 'push',
        'plan.changed': 'app',
        swaps: 'push-and-email',
        'plan.drafted': 'app',
        approvals: 'app',
        head: 'push',
        'came-of-age': 'app',
        quietStart: '22:00',
        quietEnd: '06:30',
        overviewAt: '07:15',
        emailFallback: false,
        weekSummary: false,
        version: 2,
      },
      offered: ['plan.published', 'plan.changed', 'swaps', 'plan.drafted', 'head', 'came-of-age'],
      shares: false,
      needsAddress: false,
      push: null,
    });
  });

  it('has nothing to choose for a managed account, which at 18 first needs an address (ADR-0010 §7)', async () => {
    const accountId = await managedTestAccount(test.context.db);
    const locals = { flags: on, session: { id: 'a-session', accountId, culture: 'en-BE' } };
    expect(await opened(locals)).toMatchObject({ preferences: null, needsAddress: false });
    await test.context.db.$client.query(
      'update auth.accounts set birth_date = null where id = $1',
      [accountId],
    );
    expect(await opened(locals)).toMatchObject({ preferences: null, needsAddress: true });
    expect(await saved(locals, form('0'))).toBe(403);
  });

  it('offers reminders while they are switched on (ADR-0015 §4)', async () => {
    const locals = { flags: { ...on, reminders: true }, session: await signedIn() };
    expect(await opened(locals)).toMatchObject({
      offered: [
        'plan.published',
        'reminders',
        'plan.changed',
        'swaps',
        'plan.drafted',
        'head',
        'came-of-age',
      ],
    });
  });

  it('offers the daily overview once it is released (CODE-20)', async () => {
    const locals = { flags: { ...on, 'daily-overview': true }, session: await signedIn() };
    expect(await opened(locals)).toMatchObject({
      offered: [
        'plan.published',
        'daily-overview',
        'plan.changed',
        'swaps',
        'plan.drafted',
        'head',
        'came-of-age',
      ],
    });
  });

  it('keeps the choice of the weekly summary (ADR-0014 §2)', async () => {
    const locals = { flags: on, session: await signedIn() };
    expect(await saved(locals, { ...form('0'), weekSummary: 'on' })).toEqual({ saved: true });
    expect(await opened(locals)).toMatchObject({ preferences: { weekSummary: true } });
    expect(await saved(locals, form('1'))).toEqual({ saved: true });
    expect(await opened(locals)).toMatchObject({ preferences: { weekSummary: false } });
  });

  it('offers approvals once they are released (CODE-20)', async () => {
    const locals = { flags: { ...on, 'child-approval': true }, session: await signedIn() };
    expect(await opened(locals)).toMatchObject({
      offered: [
        'plan.published',
        'plan.changed',
        'swaps',
        'plan.drafted',
        'approvals',
        'head',
        'came-of-age',
      ],
    });
  });

  it('keeps what was entered with the fields that need changing', async () => {
    const locals = { flags: on, session: await signedIn() };
    const result = await saved(locals, { ...form('0'), quietEnd: '22:00' });
    expect(result).toMatchObject({
      status: 400,
      data: { invalid: ['quietEnd'], values: { quietStart: '22:00', quietEnd: '22:00' } },
    });
  });

  it('keeps the choices over a change from another device, at the version saved now', async () => {
    const locals = { flags: on, session: await signedIn() };
    await saved(locals, form('0'));
    const result = await saved(locals, { ...form('0'), 'plan.drafted': 'push' });
    expect(result).toMatchObject({
      status: 409,
      data: {
        values: { 'plan.drafted': 'push', version: 1 },
        conflict: { 'plan.drafted': 'app', emailFallback: true, version: 1 },
      },
    });
  });

  it('isn’t there while signing in is off (CODE-20), and sends whoever isn’t signed in to sign in', async () => {
    const session = await signedIn();
    const off = { 'sign-in': false };
    expect(await opened({ flags: off, session })).toBe(404);
    expect(await saved({ flags: off, session }, form('0'))).toBe(404);
    expect(await opened({ flags: on, session: null })).toBe('/sign-in');
    expect(await saved({ flags: on, session: null }, form('0'))).toBe('/sign-in');
  });
});
