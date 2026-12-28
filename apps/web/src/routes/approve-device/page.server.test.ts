import { type JobQueue } from '@householdr/application';
import { recordingLogger } from '@householdr/application/testing';
import {
  currentSession,
  deviceCookie,
  signInWithPassword,
  type PasskeysContext,
  type Session,
} from '@householdr/auth';
import {
  createTestAccount,
  hereAndElsewhere,
  onlyElsewhere,
  signedInBrowser,
  startTestQueue,
  testSignInContext,
} from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { deviceCodeCookie } from '#lib/server/device-code.js';
import { actions as ask, load as waiting } from '../sign-in/device/+page.server';
import { POST as poll } from '../sign-in/device/session/+server';
import { load as signedInAs } from '../signed-in/+page.server';
import { actions, load } from './+page.server';
import { GET as link } from './[code]/+server';

// The routes of signing in from another device (ADR-0010 §4) map the results of `auth` to pages,
// redirects and form errors (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: PasskeysContext;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(context) }));
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = { ...test.context, queue, logger: recordingLogger() };
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});
beforeEach(async () => {
  await test.context.db.$client.query('delete from auth.rate_limits');
});

const site = 'https://householdr.example.org';
const password = 'correct horse battery staple';
const userAgent = 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0';
const on = { 'sign-in': true };
let next = 0;

/** A browser: its cookies, and who is signed in on it. */
class Device {
  readonly jar = new Map<string, string>();
  constructor(
    readonly address: string,
    public session: Session | null = null,
    readonly flags: Record<string, boolean> = on,
  ) {}

  /** A request to `path`, with `fields` as a form's if any. */
  event(path: string, fields?: Record<string, string>, origin = site) {
    const body = new FormData();
    for (const [name, value] of Object.entries(fields ?? {})) body.set(name, value);
    const url = new URL(path, site);
    const headers = { 'user-agent': userAgent, origin };
    return {
      locals: { flags: this.flags, session: this.session },
      url,
      params: { code: url.pathname.split('/').at(-1) },
      request: new Request(url, fields ? { method: 'POST', body, headers } : { headers }),
      cookies: {
        get: (name: string) => this.jar.get(name),
        set: (name: string, value: string) => this.jar.set(name, value),
        delete: (name: string) => this.jar.delete(name),
      },
      getClientAddress: () => this.address,
      // Each route's own event type names its route; these take what any of them reads.
    } as never;
  }
}

/** What a route answered: its data, a redirect's address, or an error's status. */
const outcome = async (answer: () => unknown): Promise<unknown> => {
  try {
    const result = await answer();
    if (isActionFailure(result)) {
      const data: unknown = result.data;
      return { status: result.status, ...(data as object) };
    }
    return result;
  } catch (thrown) {
    if (isRedirect(thrown)) return thrown.location;
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

/** A new account signed in on a phone. */
const phone = async () => {
  const email = `person-${String(++next)}@example.org`;
  await createTestAccount(test.context.auth, { email, password });
  const result = await signInWithPassword(
    context,
    { email, password },
    { address: '192.0.2.1', userAgent },
  );
  if (!result.ok) throw new Error('Not signed in.');
  const cookie = result.cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
  const { session } = await currentSession(context.auth, new Headers({ cookie }));
  return { device: new Device('192.0.2.1', session), email };
};

/** A laptop that shows a code. */
const laptop = async () => {
  const device = new Device('198.51.100.7');
  expect(await outcome(() => ask.ask(device.event('/sign-in/device', {})))).toBe('/sign-in/device');
  const shown = (await waiting(device.event('/sign-in/device'))) as {
    asked: { code: string; qr: { size: number } } | null;
  };
  if (!shown.asked) throw new Error('No code.');
  return { device, code: shown.asked.code, qr: shown.asked.qr };
};

const polled = async (device: Device) => {
  const response = await poll(device.event('/sign-in/device/session', {}));
  return ((await response.json()) as { state: string }).state;
};

describe('signing in a new device from another one (ADR-0010 §4)', () => {
  it('goes from the code on the new device to its session, named by the account', async () => {
    const [{ device: approver, email }, asking] = [await phone(), await laptop()];
    expect(asking.qr.size).toBeGreaterThan(20);
    expect(await polled(asking.device)).toBe('waiting');
    expect(
      await outcome(() => ask.collect(asking.device.event('/sign-in/device', {}))),
    ).toMatchObject({ status: 409, error: 'waiting' });
    expect(await outcome(() => link(approver.event(`/approve-device/${asking.code}`)))).toBe(
      '/approve-device',
    );
    const page = await outcome(() => load(approver.event('/approve-device')));
    expect(page).toMatchObject({
      device: { code: asking.code, browser: 'Firefox', minutesAgo: 0 },
      ...{ problem: null, email, confirm: false, approved: false },
    });
    // Opening the link approved nothing.
    expect(await polled(asking.device)).toBe('waiting');
    const { id } = (page as { device: { id: string } }).device;
    expect(
      await outcome(() => actions.approve(approver.event('/approve-device', { device: id }))),
    ).toBe('/approve-device?approved');
    expect(approver.jar.has(deviceCodeCookie.name)).toBe(false);
    expect(await outcome(() => ask.collect(asking.device.event('/sign-in/device', {})))).toBe(
      '/signed-in',
    );
    const cookie = Array.from(asking.device.jar, ([name, value]) => `${name}=${value}`).join('; ');
    const { session } = await currentSession(context.auth, new Headers({ cookie }));
    expect(session?.accountId).toBe(approver.session?.accountId);
    asking.device.session = session;
    expect(await outcome(() => signedInAs(asking.device.event('/signed-in')))).toEqual({ email });
    expect(await polled(asking.device)).toBe('expired');
  });

  it('ends the session the new device had once it is signed in, and no other (ADR-0010 §6)', async () => {
    const signIns = [
      (device: Device) => polled(device),
      (device: Device) => outcome(() => ask.collect(device.event('/sign-in/device', {}))),
    ];
    for (const signIn of signIns) {
      const [{ device: approver }, { device, code }] = [await phone(), await laptop()];
      const { session, left } = await signedInBrowser(context);
      device.session = session;
      await signIn(device);
      expect(await left()).toEqual(hereAndElsewhere);
      await outcome(() => link(approver.event(`/approve-device/${code}`)));
      const page = await outcome(() => load(approver.event('/approve-device')));
      const { id } = (page as { device: { id: string } }).device;
      await outcome(() => actions.approve(approver.event('/approve-device', { device: id })));
      expect(['signed-in', '/signed-in']).toContain(await signIn(device));
      expect(await left()).toEqual(onlyElsewhere);
    }
  });

  it('keeps the code while someone signs in first', async () => {
    const device = new Device('192.0.2.1');
    expect(await outcome(() => link(device.event('/approve-device/ABCD-EFGH')))).toBe(
      '/sign-in?next=approve-device',
    );
    expect(device.jar.get(deviceCodeCookie.name)).toBe('ABCD-EFGH');
    expect(await outcome(() => load(device.event('/approve-device')))).toBe('/sign-in');
  });

  it('finds a device by a typed code, and keeps a wrong one in the form (UI-10)', async () => {
    const [{ device }, { code }] = [await phone(), await laptop()];
    const find = (typed: string) =>
      outcome(() => actions.find(device.event('/approve-device', { code: typed })));
    expect(await find('AAAA-AAAA')).toEqual({
      ...{ status: 404, typed: 'AAAA-AAAA', error: 'not-found' },
    });
    expect(await find(code.toLowerCase())).toBe('/approve-device');
    expect(await outcome(() => load(device.event('/approve-device')))).toMatchObject({
      device: { code },
    });
  });

  it('forgets a code that no longer works, and says so', async () => {
    const { device } = await phone();
    device.jar.set(deviceCodeCookie.name, 'AAAA-AAAA');
    expect(await outcome(() => load(device.event('/approve-device')))).toMatchObject({
      ...{ device: null, problem: 'not-found' },
    });
    expect(await outcome(() => load(device.event('/approve-device')))).toMatchObject({
      ...{ device: null, problem: null },
    });
    const gone = { device: '5f0c1f0e-0000-4000-8000-000000000000' };
    expect(
      await outcome(() => actions.approve(device.event('/approve-device', gone))),
    ).toMatchObject({ status: 410, error: 'not-found' });
  });

  it('asks to confirm it’s them after 10 minutes, and keeps the code (§6)', async () => {
    const [{ device }, { code }] = [await phone(), await laptop()];
    await outcome(() => link(device.event(`/approve-device/${code}`)));
    const longAgo = context.clock.now().subtract({ minutes: 10 }).toString();
    await test.context.db.$client.query('update auth.sessions set created_at = $1 where id = $2', [
      longAgo,
      device.session?.id,
    ]);
    const page = await outcome(() => load(device.event('/approve-device')));
    expect(page).toMatchObject({ confirm: true, device: { code } });
    const { id } = (page as { device: { id: string } }).device;
    expect(
      await outcome(() => actions.approve(device.event('/approve-device', { device: id }))),
    ).toBe('/approve-device');
    expect(device.jar.get(deviceCodeCookie.name)).toBe(code);
  });

  it('says when too many codes were asked for or typed (ADR-0017 §5)', async () => {
    const { device: asking } = await laptop();
    const again = () => outcome(() => ask.ask(asking.event('/sign-in/device', {})));
    for (let asked = 1; asked < 5; asked++) expect(await again()).toBe('/sign-in/device');
    expect(await again()).toEqual({ status: 429, error: 'limit' });
    const { device } = await phone();
    const find = () =>
      outcome(() => actions.find(device.event('/approve-device', { code: 'AAAA-AAAA' })));
    for (let typed = 0; typed < 20; typed++) expect(await find()).toMatchObject({ status: 404 });
    expect(await find()).toMatchObject({ status: 429, error: 'limit' });
  });

  it('shows no code to a browser that didn’t ask, and signs it in to nothing', async () => {
    const device = new Device('198.51.100.7');
    expect(await outcome(() => waiting(device.event('/sign-in/device')))).toEqual({ asked: null });
    expect(await polled(device)).toBe('expired');
    device.jar.set(deviceCookie, 'made-up');
    expect(await outcome(() => ask.collect(device.event('/sign-in/device', {})))).toMatchObject({
      status: 410,
      error: 'expired',
    });
  });

  it('answers only this site’s own page (ADR-0017 §4)', async () => {
    const { device } = await laptop();
    const elsewhere = device.event('/sign-in/device/session', {}, 'https://example.com');
    expect(await outcome(() => poll(elsewhere))).toBe(403);
  });

  it('isn’t there while signing in is off (CODE-20)', async () => {
    const { device: signedIn } = await phone();
    const device = new Device('192.0.2.1', signedIn.session, { 'sign-in': false });
    for (const answer of [
      () => waiting(device.event('/sign-in/device')),
      () => ask.ask(device.event('/sign-in/device', {})),
      () => ask.collect(device.event('/sign-in/device', {})),
      () => poll(device.event('/sign-in/device/session', {})),
      () => link(device.event('/approve-device/ABCD-EFGH')),
      () => load(device.event('/approve-device')),
      () => actions.find(device.event('/approve-device', { code: 'ABCD-EFGH' })),
      () => actions.approve(device.event('/approve-device', { device: 'x' })),
      () => signedInAs(device.event('/signed-in')),
    ]) {
      expect(await outcome(answer)).toBe(404);
    }
  });
});
