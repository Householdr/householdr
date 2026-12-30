import { currentSession, keepTasksHere, restingCookie, signInWithPassword } from '@householdr/auth';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST } from './+server';

// Who gets a copy of their own tasks from this endpoint, and who is refused (ADR-0050 §3, §5; TEST-4),
// against a real database (TEST-11). What is in it is tested in `kept-tasks.test.ts`.

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const site = 'https://householdr.example.org';
const password = 'correct horse battery staple';

/** Someone signed in, whose browser keeps their tasks unless not. */
const signedIn = async (keeps = true) => {
  const email = `robin-${crypto.randomUUID()}@example.org`;
  await createTestAccount(test.context.auth, { email, password });
  const result = await signInWithPassword(
    test.context,
    { email, password },
    { address: '192.0.2.1', userAgent: null },
  );
  if (!result.ok) throw new Error(result.error);
  const cookie = result.cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`);
  const now = async () =>
    (await currentSession(test.context.auth, new Headers({ cookie: cookie.join('; ') }))).session;
  const session = await now();
  if (!session) throw new Error('No session');
  if (keeps) await keepTasksHere(test.context, session, true);
  return await now();
};
type Session = Awaited<ReturnType<typeof signedIn>>;

const sent = async (
  session: Session,
  {
    body = { account: session?.accountId, ticked: [] },
    on = true,
    origin = site,
    resting,
  }: { body?: unknown; on?: boolean; origin?: string; resting?: string } = {},
) => {
  const request = new Request(`${site}/kept-tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify(body),
  });
  const cookies = { get: (name: string) => (name === restingCookie ? resting : undefined) };
  const locals = { flags: { 'offline-tasks': on }, session };
  const event = { cookies, locals, request, url: new URL(request.url) };
  try {
    return (await (await POST(event as unknown as Parameters<typeof POST>[0])).json()) as unknown;
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

describe('the copy of someone’s own tasks (ADR-0050)', () => {
  it('goes to a browser that keeps them, with how long it is shown', async () => {
    expect(await sent(await signedIn())).toMatchObject({
      said: [],
      copy: { lasts: 3 * 24 * 60 * 60 * 1000, language: 'en', households: [] },
    });
  });

  it('doesn’t go to one that doesn’t, or that several children use', async () => {
    expect(await sent(await signedIn(false))).toEqual({ said: [], copy: null });
    const shared = await sent(await signedIn(), { resting: 'children' });
    expect(shared).toEqual({ said: [], copy: null });
  });

  it('is refused to anyone else, and while it isn’t released', async () => {
    const [robin, other] = [await signedIn(), await signedIn()];
    expect(await sent(robin, { on: false })).toBe(404);
    expect(await sent(null)).toBe(401);
    expect(await sent(robin, { origin: 'https://elsewhere.example' })).toBe(403);
    // Someone else signed in since the page opened: the session decides whose it is.
    expect(await sent(robin, { body: { account: other?.accountId, ticked: [] } })).toBe(403);
    for (const body of [null, {}]) expect(await sent(robin, { body })).toBe(403);
    expect(await sent(robin, { body: { account: robin?.accountId, ticked: 'x' } })).toBe(400);
  });
});
