import {
  agreeToDeletion,
  changeHouseholdSettings,
  createHousehold,
  householdSettings,
  membership,
  removeMember,
} from '@householdr/application';
import { startWithTask } from '@householdr/application/testing';
import { signOut, suspendAccount } from '@householdr/auth';
import {
  addTestChild,
  breakConnections,
  createTestAccount,
  idleQueue,
  testAccounts,
  testSignInContext,
} from '@householdr/auth/testing';
import { isHttpError } from '@sveltejs/kit';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './+server';

// The stream an open page of a household holds (ADR-0019 §1–§3): what it hears, who it is for, and
// when it ends, against a real database that announces for real (TEST-4, TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let accounts: Awaited<ReturnType<typeof testAccounts>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
vi.mock('#lib/server/current-flags.js', () => ({
  currentFlags: () => ({ 'live-updates': switchedOn }),
}));
let switchedOn = true;
const listenerName = crypto.randomUUID();

beforeAll(async () => {
  test = await testSignInContext();
  accounts = await testAccounts(test.url);
  vi.stubEnv('DATABASE_URL', `${test.url}&application_name=${listenerName}`);
  // The checks come when a test says so; everything else runs on.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});
const open = new Set<ReadableStreamDefaultReader<Uint8Array>>();
beforeEach(() => {
  switchedOn = true;
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
});
afterEach(async () => {
  for (const reader of open) await reader.cancel();
  open.clear();
  vi.restoreAllMocks();
});
afterAll(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await accounts.close();
  await test.close();
});

/** The account's part of a request: a session of its own. */
const signedIn = async (accountId: string) => {
  const { internalAdapter } = await test.context.auth.$context;
  const { id } = await internalAdapter.createSession(accountId);
  const account = { accountId, name: 'Robin', culture: 'en-BE' };
  return { id, ...account, managed: false, approved: false, keepsTasks: false };
};

/** Ash Lane with Robin, its head, signed in with two factors, and Mia, a child with an account. */
const household = async () => {
  const email = `robin-${crypto.randomUUID()}@example.org`;
  const accountId = await createTestAccount(test.context.auth, {
    email,
    password: 'correct horse battery staple',
  });
  // Heads need two factors (ADR-0010 §3).
  await accounts.addSecondFactor(email);
  const created = await createHousehold(
    {
      db: test.context.db,
      actor: { account: accountId, twoFactor: true },
      account: { id: accountId, managed: false, guardians: [] },
    },
    {
      name: 'Ash Lane',
      headName: 'Robin',
      country: 'BE',
      timeZone: 'Europe/Brussels',
      language: 'en',
      weekStartDay: 1,
      adult: true,
    },
  );
  if (!created.ok) throw new Error(`No household: ${created.error}`);
  const { householdId } = created;
  const child = await addTestChild(test.context.db, householdId);
  const as = async (account: string) => {
    const member = await membership(test.context, account, householdId);
    if (!member) throw new Error('Not a member');
    return {
      session: await signedIn(account),
      membership: { householdId, member },
      flags: { 'live-updates': true },
    };
  };
  const { db, clock, queue } = test.context;
  const robin = await as(accountId);
  const context = { db, clock, queue, ...robin.membership, recentSignIn: true };
  return { email, robin, mia: await as(child), context };
};

const request = async (locals: object) => GET({ locals } as unknown as Parameters<typeof GET>[0]);

/** The stream of a page opened with `locals`: what it said so far, and waiting for more. */
const opened = async (locals: object) => {
  const response = await request(locals);
  expect(response.status).toBe(200);
  const reader = response.body?.getReader();
  if (!reader) throw new Error('No stream');
  open.add(reader);
  const decoder = new TextDecoder();
  let said = '';
  let ended = false;
  const more = async () => {
    const { done, value } = await reader.read();
    if (done) ended = true;
    else said += decoder.decode(value);
  };
  await more();
  return {
    response,
    /** Everything it says up to and with `text`. */
    until: async (text: string) => {
      while (!said.includes(text)) {
        if (ended) throw new Error(`It ended after: ${said}`);
        await more();
      }
      return said;
    },
    /** Everything it still says before it ends. */
    end: async () => {
      while (!ended) await more();
      return said;
    },
  };
};

/** Renames the household, which each of its pages hears of. */
const rename = async ({ context }: Awaited<ReturnType<typeof household>>, name: string) => {
  const now = await householdSettings(context);
  if (!now.ok) throw new Error('No settings');
  expect(await changeHouseholdSettings(context, { ...now.settings, name })).toEqual({ ok: true });
};

const nextCheck = () => vi.advanceTimersByTime(25_000);

const refused = async (locals: object) => {
  try {
    return (await request(locals)).status;
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

describe('what an open page hears (ADR-0019 §1, clarification)', () => {
  it('is what kind of thing changed, and whether it was their own doing, and nothing else', async () => {
    const h = await household();
    const [robin, mia] = [await opened(h.robin), await opened(h.mia)];
    expect(robin.response.headers.get('content-type')).toBe('text/event-stream');
    expect(robin.response.headers.get('x-accel-buffering')).toBe('no');
    await rename(h, 'Elm Lane');
    const start = String.raw`^retry: \d+\n\n`;
    const event = 'event: household\ndata: ';
    expect(await robin.until(event)).toMatch(new RegExp(`${start}${event}yours\n\n$`));
    expect(await mia.until(event)).toMatch(new RegExp(`${start}${event}other\n\n$`));
  });

  it('is a draft for a head who may see drafts, and for nobody else (ADR-0006 §2)', async () => {
    const h = await household();
    const [robin, mia] = [await opened(h.robin), await opened(h.mia)];
    expect(await startWithTask(h.context, 'now')).toMatchObject({ drafted: true });
    await robin.until('event: draft\n');
    // Announced after the draft, so by then the draft would have come.
    await rename(h, 'Elm Lane');
    const heard = await mia.until('event: household\ndata: other\n\nevent: household\n');
    expect(heard).not.toContain('draft');
  });

  it('is no draft for a head who no longer is one, however recently', async () => {
    const h = await household();
    // Mia, as if they were a head when their page opened.
    const { householdId, member } = h.mia.membership;
    const head = { ...member, role: 'head', twoFactor: true };
    const mia = await opened({ ...h.mia, membership: { householdId, member: head } });
    expect(await startWithTask(h.context, 'now')).toMatchObject({ drafted: true });
    await mia.until('event: household\n');
    nextCheck();
    expect(await mia.until('\n\n:\n\n')).not.toContain('draft');
  });

  it('is nothing of another household', async () => {
    const [one, other] = [await household(), await household()];
    const robin = await opened(one.robin);
    await rename(other, 'Oak Lane');
    await rename(one, 'Elm Lane');
    expect((await robin.until('event: ')).match(/event: /g)).toHaveLength(1);
  });
});

describe('when a stream ends (ADR-0019 §1, §3)', () => {
  it('stays open while everything holds, with a comment line every 25 seconds', async () => {
    const h = await household();
    const robin = await opened(h.robin);
    nextCheck();
    await robin.until('\n\n:\n\n');
    nextCheck();
    await robin.until('\n\n:\n\n:\n\n');
  });

  it('ends within 25 seconds of signing out, on this device or by another', async () => {
    const h = await household();
    const robin = await opened(h.robin);
    const elsewhere = { ...h.robin, session: await signedIn(h.robin.session.accountId) };
    const other = await opened(elsewhere);
    await signOut(test.context, h.robin.session);
    nextCheck();
    await robin.end();
    await other.until('\n\n:\n\n');
  });

  it('ends with the membership', async () => {
    const h = await household();
    const [robin, mia] = [await opened(h.robin), await opened(h.mia)];
    const { member } = h.mia.membership;
    expect(await removeMember({ ...h.context, queue: idleQueue }, { member: member.id })).toEqual({
      ok: true,
    });
    nextCheck();
    await mia.end();
    await robin.until('\n\n:\n\n');
  });

  it('ends for everyone once the household closes (ADR-0012 §6)', async () => {
    const h = await household();
    const [robin, mia] = [await opened(h.robin), await opened(h.mia)];
    const closed = { ok: true, closed: true };
    expect(await agreeToDeletion(h.context, { step: 'start-closes' })).toEqual(closed);
    nextCheck();
    await robin.end();
    await mia.end();
    // The guard finds no membership any more, so the page's next stream is refused.
    const { accountId } = h.robin.session;
    expect(await membership(test.context, accountId, h.context.householdId)).toBeNull();
  });

  it('ends for a suspended account, and for a child of a household paused by it (ADR-0018 §8)', async () => {
    const h = await household();
    const [robin, mia] = [await opened(h.robin), await opened(h.mia)];
    const suspending = { email: h.email, reason: 'lost-access', caseNumber: '1' };
    await suspendAccount(test.context, suspending, { preview: false });
    nextCheck();
    await robin.end();
    await mia.end();
  });

  it('ends once live updates are switched off, and none opens then (ADR-0015 §4)', async () => {
    const h = await household();
    const robin = await opened(h.robin);
    switchedOn = false;
    nextCheck();
    await robin.end();
    // What tells the browser not to connect again.
    expect(await refused({ ...h.robin, flags: { 'live-updates': false } })).toBe(204);
  });

  it('ends when the listening connection breaks, and a new one hears of changes again', async () => {
    const h = await household();
    const robin = await opened(h.robin);
    await breakConnections(listenerName);
    await robin.end();
    const again = await opened(h.robin);
    await rename(h, 'Elm Lane');
    await again.until('event: household\n');
  });
});

describe('who may open one', () => {
  it('is nobody the guard didn’t find a member (ADR-0017 §2)', async () => {
    const h = await household();
    expect(await refused({ ...h.robin, membership: null })).toBe(404);
    expect(await refused({ ...h.robin, session: null })).toBe(404);
  });

  it('is each session for ten at once, and again once one closes', async () => {
    const h = await household();
    const streams = await Promise.all(Array.from({ length: 10 }, () => opened(h.robin)));
    expect(streams).toHaveLength(10);
    expect(await refused(h.robin)).toBe(429);
    // Another of the household's sessions isn't held back by it.
    await opened(h.mia);
    await [...open][0]?.cancel();
    await opened(h.robin);
  });

  // The last test, as it stops the module as it stops the server.
  it('is nobody any more once the server stops, which ends those there are (ADR-0008 §13)', async () => {
    const h = await household();
    const robin = await opened(h.robin);
    process.emit('SIGTERM');
    await robin.end();
    expect(await refused(h.robin)).toBe(503);
  });
});
