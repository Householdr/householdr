import {
  accountOf,
  addChild,
  createHousehold,
  membership,
  type JobQueue,
} from '@householdr/application';
import { managedTestAccount, recordingLogger } from '@householdr/application/testing';
import {
  currentSession,
  deviceCookie,
  restingCookie,
  sessionCookie,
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
  testSessionOf,
  testSignInContext,
} from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { m } from '#lib/paraglide/messages.js';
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

/** Makes the account of `email` a head with two factors, who added Mia, who has only a profile. */
const childOf = async ({ email, session }: { email: string; session: Session }) => {
  const { db, clock } = context;
  const { accountId } = session;
  await testPasskey(accountId, email);
  const created = await createHousehold(
    { db, actor: { account: accountId, twoFactor: true }, account: await accountOf(db, accountId) },
    {
      ...{ name: 'Ash Lane', headName: 'Robin', country: 'BE', timeZone: 'Europe/Brussels' },
      ...{ language: 'en', weekStartDay: 1, adult: true },
    },
  );
  if (!created.ok) throw new Error('No household');
  const { householdId } = created;
  const member = await membership(context, accountId, householdId);
  if (!member) throw new Error('No member');
  const consentText = { text: 'A profile', language: 'en' };
  const birthDate = clock.now().toZonedDateTimeISO('UTC').toPlainDate().subtract({ years: 9 });
  const added = await addChild(
    { db, clock, householdId, member, consentText },
    { name: 'Mia', birthDate: birthDate.toString(), consent: true },
  );
  if (!added.ok) throw new Error('No child');
  return { householdId, mia: added.memberId };
};

/** Gives the account a second factor: a passkey that no device holds. */
const testPasskey = (account: string, credential: string) =>
  context.db.$client.query(
    `insert into auth.passkeys (id, user_id, public_key, credential_id, counter, device_type, backed_up)
     values (gen_random_uuid(), $1, 'a-key', $2, 0, 'singleDevice', false)`,
    [account, credential],
  );

/** A laptop that shows a code, or a child's tablet that asks for a parent. */
const laptop = async ({
  child = false,
  before,
}: { child?: boolean; before?: (device: Device) => Promise<void> } = {}) => {
  const flags = { ...on, 'children-accounts': child };
  const device = new Device(child ? '203.0.113.9' : '198.51.100.7', null, flags);
  const path = child ? '/sign-in/device?child' : '/sign-in/device';
  await before?.(device);
  expect(await outcome(() => ask.ask(device.event(path, {})))).toBe(path);
  const shown = (await waiting(device.event(path))) as {
    asked: { code: string; qr: { size: number } } | null;
  };
  if (!shown.asked) throw new Error('No code.');
  return { device, code: shown.asked.code, qr: shown.asked.qr };
};

/** Puts a child with `guardians` on `asking`: one using it, or resting there. */
const put = async (asking: Device, guardians: string[], resting: boolean) => {
  const child = await managedTestAccount(context.db, { guardians });
  const { session, headers } = await testSessionOf(context.auth, child);
  const [, value = ''] = (headers.get('cookie') ?? '').split('=');
  asking.jar.set(resting ? restingCookie : sessionCookie, decodeURIComponent(value));
  if (!resting) asking.session = session;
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
      ...{
        problem: null,
        account: email,
        confirm: false,
        approved: null,
        children: null,
        ofAge: [],
      },
    });
    // Opening the link approved nothing.
    expect(await polled(asking.device)).toBe('waiting');
    const { id } = (page as { device: { id: string } }).device;
    expect(
      await outcome(() =>
        actions.approve(approver.event('/approve-device', { device: id, account: 'own' })),
      ),
    ).toBe('/approve-device?approved=own');
    expect(approver.jar.has(deviceCodeCookie.name)).toBe(false);
    expect(await outcome(() => ask.collect(asking.device.event('/sign-in/device', {})))).toBe(
      '/signed-in',
    );
    const cookie = Array.from(asking.device.jar, ([name, value]) => `${name}=${value}`).join('; ');
    const { session } = await currentSession(context.auth, new Headers({ cookie }));
    expect(session?.accountId).toBe(approver.session?.accountId);
    asking.device.session = session;
    expect(await outcome(() => signedInAs(asking.device.event('/signed-in')))).toEqual({
      account: email,
    });
    expect(await polled(asking.device)).toBe('expired');
  });

  it('signs in a child, chosen by their guardian, who is asked for consent the first time (§7)', async () => {
    const guardian = await phone();
    const flags = { ...on, 'children-accounts': true };
    const own = guardian.device.session;
    if (!own) throw new Error('Not signed in.');
    const { householdId, mia } = await childOf({ email: guardian.email, session: own });
    const device = new Device('192.0.2.1', own, flags);
    const asking = await laptop({ child: true });
    await outcome(() => link(device.event(`/approve-device/${asking.code}`)));
    const page = (await outcome(() => load(device.event('/approve-device')))) as {
      device: { id: string };
    };
    const value = `profile:${householdId}:${mia}`;
    expect(page).toMatchObject({
      children: { accounts: [], profiles: [{ value, name: 'Mia', household: 'Ash Lane' }] },
    });
    const approve = (fields: Record<string, string>, from = device) =>
      outcome(() =>
        actions.approve(from.event('/approve-device', { device: page.device.id, ...fields })),
      );
    expect(await approve({})).toEqual({
      ...{ status: 400, typed: '', error: 'account', chosen: '' },
    });
    expect(await approve({ account: value })).toMatchObject({
      ...{ status: 400, error: 'consent', chosen: value },
    });
    // Not while it isn't released (CODE-20).
    expect(await approve({ account: value, consent: 'on' }, guardian.device)).toBe(403);
    expect(await approve({ account: value, consent: 'on' })).toBe('/approve-device?approved=child');
    const after = await outcome(() => load(device.event('/approve-device?approved=child')));
    expect(after).toMatchObject({
      approved: 'child',
      children: { accounts: [{ name: 'Mia', household: 'Ash Lane' }], profiles: [] },
    });
    expect(await polled(asking.device)).toBe('signed-in');
    // The sentence that was on the page is kept, in its language.
    const results: unknown = await context.db.$client.query(
      `begin; select set_config('householdr.household_id', '${householdId}', true);
       select text, language from parental_consents where text <> 'A profile'; commit`,
    );
    const consents = { rows: [{ text: m['approve-device.consent'](), language: 'en' }] };
    expect(results).toMatchObject([{}, {}, consents, {}]);
    // Once a head unlinks that account, it is told apart from the profile, which is offered again.
    await context.db.$client.query(
      `begin; select set_config('householdr.household_id', '${householdId}', true);
       update members set account_id = null where id = '${mia}'; commit`,
    );
    expect(await outcome(() => load(device.event('/approve-device')))).toMatchObject({
      children: {
        accounts: [{ name: 'Mia', household: 'In no household with you' }],
        profiles: [{ value, name: 'Mia', household: 'Ash Lane' }],
      },
    });
  });

  it('signs in no child whose guardian doesn’t look after those on the device (§7, clarification)', async () => {
    const guardian = await phone();
    const flags = { ...on, 'children-accounts': true };
    const own = guardian.device.session;
    if (!own) throw new Error('Not signed in.');
    const { householdId, mia } = await childOf({ email: guardian.email, session: own });
    const device = new Device('192.0.2.1', own, flags);
    const approved = async (asking: Awaited<ReturnType<typeof laptop>>) => {
      await outcome(() => link(device.event(`/approve-device/${asking.code}`)));
      const page = await outcome(() => load(device.event('/approve-device')));
      const { id } = (page as { device: { id: string } }).device;
      const { children } = page as { children: { accounts: { value: string }[] } };
      const account = children.accounts[0]?.value ?? `profile:${householdId}:${mia}`;
      const sent = { device: id, account, consent: 'on' };
      await outcome(() => actions.approve(device.event('/approve-device', sent)));
    };
    for (const resting of [true, false]) {
      const refused = await laptop({ child: true });
      await put(refused.device, [], resting);
      await approved(refused);
      expect(await polled(refused.device)).toBe('others');
      const taken = await laptop({ child: true });
      await put(taken.device, [own.accountId], resting);
      await approved(taken);
      expect(await polled(taken.device)).toBe('signed-in');
    }
  });

  it('says before approving that children use the device, and offers none to who may not (§7)', async () => {
    const guardian = await phone();
    const flags = { ...on, 'children-accounts': true };
    const own = guardian.device.session;
    if (!own) throw new Error('Not signed in.');
    const { householdId, mia } = await childOf({ email: guardian.email, session: own });
    const device = new Device('192.0.2.1', own, flags);
    /** What the page shows for a tablet with a child of `guardians` on it. */
    const shown = async (guardians: string[], resting: boolean) => {
      const { code } = await laptop({
        child: true,
        before: (asking) => put(asking, guardians, resting),
      });
      await outcome(() => link(device.event(`/approve-device/${code}`)));
      return outcome(() => load(device.event('/approve-device')));
    };
    for (const resting of [true, false]) {
      expect(await shown([own.accountId], resting)).toMatchObject({
        ...{ refused: false, shared: true },
        children: { profiles: [{ name: 'Mia' }] },
      });
      const page = await shown([], resting);
      expect(page).toMatchObject({ refused: true, shared: false, children: null, ofAge: [] });
      // Sent all the same, it leads back to the page that says so.
      const { id } = (page as { device: { id: string } }).device;
      const sent = { device: id, account: `profile:${householdId}:${mia}`, consent: 'on' };
      const answer = await outcome(() => actions.approve(device.event('/approve-device', sent)));
      expect(answer).toBe('/approve-device');
      expect(await outcome(() => load(device.event('/approve-device')))).toMatchObject({
        refused: true,
      });
    }
  });

  it('says nothing of the children on a device to someone who guards none (§7)', async () => {
    const { device } = await phone();
    const adult = new Device('192.0.2.1', device.session, { ...on, 'children-accounts': true });
    for (const child of [false, true]) {
      const { code } = await laptop({ child, before: (asking) => put(asking, [], true) });
      await outcome(() => link(adult.event(`/approve-device/${code}`)));
      const page = await outcome(() => load(adult.event('/approve-device')));
      expect(page).toMatchObject({ refused: false, shared: false, device: { code } });
      expect(JSON.stringify(page)).not.toContain('not-allowed');
    }
  });

  it('offers someone who guards no child nothing for a device that asked for a parent (§4)', async () => {
    const { device } = await phone();
    const adult = new Device('192.0.2.1', device.session, { ...on, 'children-accounts': true });
    const tablet = await laptop({ child: true });
    // By the link of the QR code, and by the code typed.
    await outcome(() => link(adult.event(`/approve-device/${tablet.code}`)));
    const linked = await outcome(() => load(adult.event('/approve-device')));
    expect(linked).toMatchObject({ device: { forChild: true }, children: null });
    adult.jar.delete(deviceCodeCookie.name);
    await outcome(() => actions.find(adult.event('/approve-device', { code: tablet.code })));
    expect(await outcome(() => load(adult.event('/approve-device')))).toMatchObject(
      linked as object,
    );
    const { id } = (linked as { device: { id: string } }).device;
    const sent = { device: id, account: 'own' };
    expect(await outcome(() => actions.approve(adult.event('/approve-device', sent)))).toBe(403);
    expect(await polled(tablet.device)).toBe('waiting');
  });

  it('shows a device only a code of the kind its page asks for, so either way leads back', async () => {
    const { device } = await laptop({ child: true });
    const shown = (path: string) => waiting(device.event(path));
    expect(await shown('/sign-in/device?child')).toMatchObject({ child: true, asked: {} });
    expect(await shown('/sign-in/device')).toEqual({ child: false, using: false, asked: null });
    await outcome(() => ask.ask(device.event('/sign-in/device', {})));
    expect(await shown('/sign-in/device')).toMatchObject({ child: false, asked: {} });
    expect(await shown('/sign-in/device?child')).toEqual({
      child: true,
      using: false,
      asked: null,
    });
  });

  it('asks for a parent on a child’s device, once that is released', async () => {
    const at = (flags: Record<string, boolean>) => {
      const device = new Device('203.0.113.9', null, flags);
      return Promise.all([
        outcome(() => waiting(device.event('/sign-in/device?child'))),
        outcome(() => ask.ask(device.event('/sign-in/device?child', {}))),
      ]);
    };
    expect(await at({ ...on, 'children-accounts': true })).toEqual([
      { child: true, using: false, asked: null },
      '/sign-in/device?child',
    ]);
    expect(await at({ ...on, 'children-accounts': false })).toEqual([
      { child: false, using: false, asked: null },
      '/sign-in/device',
    ]);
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
      await outcome(() =>
        actions.approve(approver.event('/approve-device', { device: id, account: 'own' })),
      );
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
    const gone = { device: '5f0c1f0e-0000-4000-8000-000000000000', account: 'own' };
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
      await outcome(() =>
        actions.approve(device.event('/approve-device', { device: id, account: 'own' })),
      ),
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
    expect(await outcome(() => waiting(device.event('/sign-in/device')))).toEqual({
      child: false,
      using: false,
      asked: null,
    });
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
