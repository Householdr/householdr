import { managedTestAccount, recordingLogger } from '@householdr/application/testing';
import { accountGuardians, accounts, pushSubscriptions, sessions } from '@householdr/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Cookie } from './cookies';
import { approvedByGuardian, confirmAddingPasskey, passkeyOptions } from './passkeys';
import { keepTasksHere, sessionCookie, type Session } from './sessions';
import {
  changeChild,
  childUsing,
  makeWay,
  mostOnDevice,
  restingCookie,
  restingOnDevice,
} from './shared-device';
import { createTestAccount, testSessionOf, testSignInContext } from './testing';

// Several children on one device: who rests, who ends and what a tap opens (ADR-0010 §7,
// clarification), on a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let context: (typeof test)['context'];
beforeAll(async () => {
  test = await testSignInContext();
  ({ context } = test);
});
afterAll(() => test.close());

/** A new session of `accountId`, as a guardian's approval starts one, or another way of signing in. */
const signIn = async (accountId: string, { approved = true } = {}) => {
  const { session, headers } = await testSessionOf(context.auth, accountId);
  if (!approved) {
    await context.db.update(sessions).set({ approved }).where(eq(sessions.id, session.id));
  }
  const [, value = ''] = (headers.get('cookie') ?? '').split('=');
  return { session, value: decodeURIComponent(value) };
};

/** A child with a managed account. */
const child = async (name: string) => {
  const id = await managedTestAccount(context.db);
  await context.db.update(accounts).set({ name }).where(eq(accounts.id, id));
  return id;
};

const adult = () =>
  createTestAccount(context.auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });

const exists = async ({ id }: Session) =>
  (await context.db.$count(sessions, eq(sessions.id, id))) === 1;

/** A browser, with the two cookies it keeps. */
class Tablet {
  session: Session | null = null;
  using: string | undefined;
  resting: string | undefined;

  take(cookies: (Cookie | null)[]) {
    for (const cookie of cookies) {
      if (cookie?.name === sessionCookie) this.using = cookie.value;
      if (cookie?.name === restingCookie) this.resting = cookie.value || undefined;
    }
  }

  /** Someone signs in on it, whoever was signed in there. */
  async start(started: Awaited<ReturnType<typeof signIn>>) {
    const cookie = { name: sessionCookie, value: started.value, options: { path: '/' } };
    this.take([cookie, await makeWay(context, this, [cookie])]);
    this.session = started.session;
    return started.session;
  }

  /** A tap on `name`. */
  async tap(name: string) {
    const [next] = (await restingOnDevice(context, this)).filter((one) => one.name === name);
    const result = await changeChild(context, this, { child: next?.id });
    if (result.ok && next) {
      this.take(result.cookies);
      const account = { culture: 'en-BE', managed: true, approved: true };
      this.session = { ...next, ...account, keepsTasks: false };
    }
    return result.ok ? 'changed' : result.error;
  }

  async names() {
    return {
      using: (await childUsing(context, this.session))?.name ?? null,
      resting: (await restingOnDevice(context, this)).map(({ name }) => name),
    };
  }
}

describe('makeWay (ADR-0010 §6, §7, clarifications)', () => {
  it('lets the child using the device rest when a guardian puts another on it', async () => {
    const tablet = new Tablet();
    const mia = await tablet.start(await signIn(await child('Mia')));
    expect(await tablet.names()).toEqual({ using: 'Mia', resting: [] });
    const kim = await tablet.start(await signIn(await child('Kim')));
    await tablet.start(await signIn(await child('Lee')));
    expect(await tablet.names()).toEqual({ using: 'Lee', resting: ['Kim', 'Mia'] });
    expect([await exists(mia), await exists(kim)]).toEqual([true, true]);
  });

  it('keeps every child on it when an adult signs in, whose own session ends with the next', async () => {
    const tablet = new Tablet();
    await tablet.start(await signIn(await child('Mia')));
    await tablet.start(await signIn(await child('Kim')));
    const robin = await tablet.start(await signIn(await adult(), { approved: false }));
    expect(await tablet.names()).toEqual({ using: null, resting: ['Kim', 'Mia'] });
    await tablet.start(await signIn(await adult(), { approved: false }));
    expect(await tablet.names()).toEqual({ using: null, resting: ['Kim', 'Mia'] });
    expect(await exists(robin)).toBe(false);
  });

  it('forgets the children once a guardian signed every one of them out elsewhere', async () => {
    const tablet = new Tablet();
    const mia = await tablet.start(await signIn(await child('Mia')));
    await tablet.start(await signIn(await adult(), { approved: false }));
    expect(tablet.resting).toBeDefined();
    await context.db.delete(sessions).where(eq(sessions.id, mia.id));
    await tablet.start(await signIn(await adult(), { approved: false }));
    expect(tablet.resting).toBeUndefined();
  });

  it('puts nobody on it who signed in another way, nor anyone with an account of their own', async () => {
    const tablet = new Tablet();
    const passkey = await tablet.start(await signIn(await child('Mia'), { approved: false }));
    expect((await tablet.names()).using).toBeNull();
    // Approved on another device of their own (§4).
    const own = await tablet.start(await signIn(await adult()));
    expect(await tablet.names()).toEqual({ using: null, resting: [] });
    await tablet.start(await signIn(await child('Kim')));
    expect(await tablet.names()).toEqual({ using: 'Kim', resting: [] });
    expect([await exists(passkey), await exists(own)]).toEqual([false, false]);
  });

  it('has a child on it once, and ends the older session', async () => {
    const tablet = new Tablet();
    const mia = await child('Mia');
    const first = await tablet.start(await signIn(mia));
    await tablet.start(await signIn(mia));
    expect(await tablet.names()).toEqual({ using: 'Mia', resting: [] });
    expect(await exists(first)).toBe(false);
  });

  it('keeps push on for a child who is put on it again (ADR-0014 §7, clarification)', async () => {
    const tablet = new Tablet();
    const mia = await child('Mia');
    const first = await tablet.start(await signIn(mia));
    const endpoint = `https://push.example.org/${first.id}`;
    const keys = { p256dh: 'key', auth: 'secret' };
    await context.db
      .insert(pushSubscriptions)
      .values({ accountId: mia, sessionId: first.id, endpoint, ...keys });
    await tablet.start(await signIn(await child('Kim')));
    const again = await tablet.start(await signIn(mia));
    const kept = await context.db
      .select({ session: pushSubscriptions.sessionId })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, endpoint));
    expect(kept).toEqual([{ session: again.id }]);
  });

  it('goes on keeping tasks for who signs in again, and not for anyone else (ADR-0050 §1)', async () => {
    const tablet = new Tablet();
    const [mia, kim] = [await child('Mia'), await child('Kim')];
    const keeps = async ({ id }: { id: string }) => {
      const [row] = await context.db
        .select({ keeps: sessions.keepsTasks })
        .from(sessions)
        .where(eq(sessions.id, id));
      return row?.keeps;
    };
    const first = await tablet.start(await signIn(mia));
    expect(await keeps(first)).toBe(false);
    await keepTasksHere(context, first, true);
    const kims = await tablet.start(await signIn(kim));
    const again = await tablet.start(await signIn(mia));
    expect([await keeps(kims), await keeps(again)]).toEqual([false, true]);
    await keepTasksHere(context, again, false);
    expect(await keeps(await tablet.start(await signIn(mia)))).toBe(false);
  });

  it('ends the session of who rested longest once it is full, and never refuses a sign-in', async () => {
    const tablet = new Tablet();
    const first = await tablet.start(await signIn(await child('First')));
    for (let more = 1; more < mostOnDevice; more += 1) {
      await tablet.start(await signIn(await child(`Child ${String(more)}`)));
    }
    expect((await tablet.names()).resting.at(-1)).toBe('First');
    await tablet.start(await signIn(await child('Last')));
    const { using, resting } = await tablet.names();
    expect({ using, resting: resting.length }).toEqual({
      using: 'Last',
      resting: mostOnDevice - 1,
    });
    expect(resting).not.toContain('First');
    expect(await exists(first)).toBe(false);
    // What fits in a cookie, however the browser writes it.
    expect(encodeURIComponent(tablet.resting ?? '').length).toBeLessThan(3000);
  });
});

describe('the children resting on a device (ADR-0010 §7, clarification)', () => {
  it('leaves out one who was signed out elsewhere, and whose session ended by itself', async () => {
    const tablet = new Tablet();
    const mia = await tablet.start(await signIn(await child('Mia')));
    const kim = await tablet.start(await signIn(await child('Kim')));
    await tablet.start(await signIn(await child('Lee')));
    await context.db.delete(sessions).where(eq(sessions.id, mia.id));
    expect((await tablet.names()).resting).toEqual(['Kim']);
    const past = new Date(Date.now() - 60_000);
    await context.db.update(sessions).set({ expiresAt: past }).where(eq(sessions.id, kim.id));
    expect((await tablet.names()).resting).toEqual([]);
  });

  it('takes nothing from a cookie that isn’t ours, and lets anyone sign in with it', async () => {
    const mia = await signIn(await child('Mia'));
    const [token = ''] = mia.value.split('.');
    const robin = await signIn(await adult());
    const passkey = await signIn(await child('Kim'), { approved: false });
    const odd = [token, `${token}.c2lnbmF0dXJl`, '~~', 'é;=%', 'x'.repeat(5000)];
    for (const resting of [...odd, robin.value, passkey.value]) {
      const tablet = new Tablet();
      tablet.resting = resting;
      expect(await tablet.names()).toEqual({ using: null, resting: [] });
      await tablet.start(await signIn(await child('Lee')));
      expect((await tablet.names()).using).toBe('Lee');
    }
    const twice = new Tablet();
    twice.resting = `x~${mia.value}~${mia.value}`;
    expect((await twice.names()).resting).toEqual(['Mia']);
  });

  it('isn’t kept signed in by being looked at', async () => {
    const tablet = new Tablet();
    const mia = await tablet.start(await signIn(await child('Mia')));
    await tablet.start(await signIn(await child('Kim')));
    const soon = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    await context.db.update(sessions).set({ expiresAt: soon }).where(eq(sessions.id, mia.id));
    expect((await tablet.names()).resting).toEqual(['Mia']);
    const [row] = await context.db.select().from(sessions).where(eq(sessions.id, mia.id));
    expect(row?.expiresAt).toEqual(soon);
  });
});

describe('changeChild (ADR-0010 §7, clarification)', () => {
  it('lets another child use the device, and the first rest, each in their own session', async () => {
    const tablet = new Tablet();
    const mia = await tablet.start(await signIn(await child('Mia')));
    const kim = await tablet.start(await signIn(await child('Kim')));
    expect(await tablet.tap('Mia')).toBe('changed');
    expect(await tablet.names()).toEqual({ using: 'Mia', resting: ['Kim'] });
    expect(tablet.session?.id).toBe(mia.id);
    expect(await tablet.tap('Kim')).toBe('changed');
    expect(tablet.session?.id).toBe(kim.id);
  });

  it('opens one while nobody is signed in, with a cookie that lasts as long as the session', async () => {
    const tablet = new Tablet();
    const mia = await tablet.start(await signIn(await child('Mia')));
    await tablet.start(await signIn(await child('Kim')));
    tablet.session = null;
    tablet.using = undefined;
    const result = await changeChild(context, tablet, { child: mia.id });
    if (!result.ok) throw new Error(result.error);
    const [using, resting] = result.cookies;
    const safe = { path: '/', secure: true, httpOnly: true, sameSite: 'lax' };
    expect(using).toMatchObject({ name: sessionCookie, options: safe });
    const [row] = await context.db.select().from(sessions).where(eq(sessions.id, mia.id));
    const left = (row?.expiresAt.getTime() ?? 0) - context.clock.now().epochMilliseconds;
    expect(using?.options.maxAge).toBe(Math.floor(left / 1000));
    // Kim signed out, so nobody rests any more and the cookie goes.
    expect(resting).toMatchObject({
      name: restingCookie,
      value: '',
      options: { ...safe, maxAge: 0 },
    });
  });

  it('proves nothing about who taps: the guardian’s approval no longer counts after it', async () => {
    const tablet = new Tablet();
    const mia = await tablet.start(await signIn(await child('Mia')));
    expect(await approvedByGuardian(context, mia)).toBe(true);
    const kim = await tablet.start(await signIn(await child('Kim')));
    expect(await approvedByGuardian(context, kim)).toBe(true);
    await tablet.tap('Mia');
    expect(await approvedByGuardian(context, mia)).toBe(false);
    await tablet.tap('Kim');
    expect(await approvedByGuardian(context, kim)).toBe(false);
  });

  it('ends a confirmation to add a passkey that wasn’t finished', async () => {
    const tablet = new Tablet();
    const mia = await tablet.start(await signIn(await child('Mia')));
    const confirming = { ...context, logger: recordingLogger() };
    const client = { address: '198.51.100.7', userAgent: null };
    // The guardian's approval just now stands in for one.
    const factor = { headers: new Headers(), client };
    const confirmed = await confirmAddingPasskey(confirming, mia, factor);
    if (!confirmed.ok) throw new Error('Not confirmed');
    const options = () => {
      const cookie = `${sessionCookie}=${encodeURIComponent(tablet.using ?? '')}`;
      return passkeyOptions(context, mia, confirmed.token, new Headers({ cookie }));
    };
    expect(await options()).toMatchObject({ ok: true });
    await tablet.start(await signIn(await child('Kim')));
    await tablet.tap('Mia');
    expect(await options()).toEqual({ ok: false, error: 'factor' });
  });

  it('isn’t for someone who isn’t on the device, whose session goes on', async () => {
    const tablet = new Tablet();
    await tablet.start(await signIn(await child('Mia')));
    const robin = await tablet.start(await signIn(await adult(), { approved: false }));
    expect(await tablet.tap('Mia')).toBe('not-allowed');
    expect(await exists(robin)).toBe(true);
  });

  it('opens only a child resting there: not the one using it, one elsewhere or one signed out', async () => {
    const tablet = new Tablet();
    const mia = await tablet.start(await signIn(await child('Mia')));
    const kim = await tablet.start(await signIn(await child('Kim')));
    const elsewhere = (await signIn(await child('Lee'))).session;
    for (const id of [kim.id, elsewhere.id, 'nobody', null, undefined]) {
      expect(await changeChild(context, tablet, { child: id })).toEqual({
        ...{ ok: false, error: 'not-found' },
      });
    }
    await context.db.delete(sessions).where(eq(sessions.id, mia.id));
    expect(await changeChild(context, tablet, { child: mia.id })).toMatchObject({ ok: false });
    expect((await tablet.names()).using).toBe('Kim');
  });

  it('goes on for someone who turned 18, until the account has an address (§7, clarifications)', async () => {
    const tablet = new Tablet();
    const mia = await child('Mia');
    await tablet.start(await signIn(mia));
    await tablet.start(await signIn(await child('Kim')));
    await context.db.delete(accountGuardians).where(eq(accountGuardians.childId, mia));
    await context.db.update(accounts).set({ birthDate: null }).where(eq(accounts.id, mia));
    expect((await tablet.names()).resting).toEqual(['Mia']);
    const own = { managed: false, email: `${mia}@example.org`, emailVerified: true };
    await context.db.update(accounts).set(own).where(eq(accounts.id, mia));
    expect((await tablet.names()).resting).toEqual([]);
  });
});
