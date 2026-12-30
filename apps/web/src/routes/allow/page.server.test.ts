import type { JobQueue } from '@householdr/application';
import { managedTestAccount } from '@householdr/application/testing';
import { accessKeysOf, assistants, endAccessKey, giveTokens, type Session } from '@householdr/auth';
import {
  createTestAccount,
  giveTestAccessKey,
  giveTestRecoveryCodes,
  startTestQueue,
  testSessionOf,
  testSignInContext,
} from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { allowingCookie } from '#lib/server/allowing.js';
import { POST as mcp } from '../mcp/+server';
import { POST as tokens } from '../oauth/token/+server';
import { tokenRequest } from '#lib/server/token-request.js';
import { actions, load } from './+page.server';

// The page where someone allows an assistant (ADR-0053 §3): it maps the results of `auth` to pages,
// redirects and form errors (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: typeof test.context & { queue: JobQueue };
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(context) }));
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = { ...test.context, queue };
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
const [chatgpt, claude] = assistants;
const verifier = 'v'.repeat(43);
const challenge = createHash('sha256').update(verifier).digest('base64url');
const asks = {
  response_type: 'code',
  client_id: chatgpt.clientId,
  redirect_uri: chatgpt.returnTo,
  code_challenge: challenge,
  code_challenge_method: 'S256',
  state: 'theirs & more',
};
const query = (changes: Record<string, string> = {}) =>
  `?${new URLSearchParams({ ...asks, ...changes }).toString()}`;
const on = { 'sign-in': true, 'access-keys': true, 'allow-assistants': true };

const sessionOf = async (id: string) => (await testSessionOf(context.auth, id)).session;
let next = 0;
const someone = async () => {
  const email = `allows-here-${String(++next)}@example.org`;
  const id = await createTestAccount(context.auth, { email, password });
  return { id, email, session: await sessionOf(id) };
};

interface Visit {
  session?: Session | null;
  search?: string;
  flags?: object;
  jar?: Map<string, string>;
  fields?: Record<string, string>;
}
/** The event of a visit; what it does to the browser's cookies ends up in `jar`. */
const eventOf = ({ session = null, search = query(), flags = on, jar, fields }: Visit) => {
  const kept = jar ?? new Map<string, string>();
  const url = new URL(`/allow${search}`, site);
  return {
    ...{ url, locals: { session, flags }, getClientAddress: () => '192.0.2.1' },
    request: new Request(url, { method: 'POST', body: new URLSearchParams(fields) }),
    cookies: {
      get: (name: string) => kept.get(name),
      set: (name: string, value: string) => kept.set(name, value),
      delete: (name: string) => kept.delete(name),
    },
  } as unknown as Parameters<typeof load>[0] & Parameters<typeof actions.allow>[0];
};
/** What `work` returned, or where it leads, or the status of its error. */
const outcome = async (work: () => unknown) => {
  try {
    return { returned: await work() };
  } catch (thrown) {
    if (isRedirect(thrown)) return { to: thrown.location };
    if (isHttpError(thrown)) return { status: thrown.status };
    throw thrown;
  }
};
const open = (visit: Visit) => outcome(() => load(eventOf(visit)));
const allow = (visit: Visit) =>
  outcome(() => actions.allow(eventOf({ fields: { 'factor-password': password }, ...visit })));
const asking = async (visit: Visit) => {
  const { returned } = await open(visit);
  const shown = (returned as { asking: unknown } | undefined)?.asking;
  return shown as Record<string, unknown> | null | undefined;
};
const keysOf = async (session: Session) => (await accessKeysOf(context, session)) ?? [];

describe('the page (ADR-0053 §3)', () => {
  it('says who asks, who is signed in, and which address follows', async () => {
    const { session, email } = await someone();
    expect(await asking({ session })).toMatchObject({
      ...{ assistant: 'ChatGPT', company: 'OpenAI', returnsTo: 'chatgpt.com', account: email },
      ...{ households: [], hindrance: null, waitDays: null },
      factor: { password: true, code: null, passkey: false },
      back: `${chatgpt.returnTo}?${new URLSearchParams({ error: 'access_denied', state: asks.state, iss: site }).toString()}`,
    });
    expect(await keysOf(session)).toEqual([]);
  });

  it.each([
    ['an app that we don’t know', { client_id: 'https://evil.example/' }],
    ['another return address', { redirect_uri: 'https://evil.example/' }],
  ])('says on its own that %s can’t connect, signed in or not', async (_, changes) => {
    const { session } = await someone();
    for (const who of [session, null]) {
      const jar = new Map<string, string>();
      const visit = { session: who, search: query(changes), jar };
      expect(await open(visit)).toEqual({ returned: { asking: null } });
      expect(jar.size).toBe(0);
    }
    const sent = await allow({ session, search: query(changes) });
    expect(isActionFailure(sent.returned) && sent.returned.status).toBe(400);
    expect(await keysOf(session)).toEqual([]);
  });

  it('tells an assistant that asks something else, at its own address', async () => {
    const { session } = await someone();
    const answer = { error: 'invalid_request', state: asks.state, iss: site };
    const to = `${chatgpt.returnTo}?${new URLSearchParams(answer).toString()}`;
    const search = query({ code_challenge_method: 'plain' });
    expect(await open({ session, search })).toEqual({ to });
    expect(await allow({ session, search })).toEqual({ to });
    expect(await keysOf(session)).toEqual([]);
  });

  it.each(Object.keys(on))('isn’t there while %s is off (CODE-20)', async (flag) => {
    const { session } = await someone();
    const flags = { ...on, [flag]: false };
    expect(await open({ session, flags })).toEqual({ status: 404 });
    expect(await allow({ session, flags })).toEqual({ status: 404 });
    expect(await outcome(() => actions.other(eventOf({ session, flags })))).toEqual({
      status: 404,
    });
  });
});

describe('signing in first (ADR-0053 §3)', () => {
  it('comes back to what was asked, once', async () => {
    const jar = new Map<string, string>();
    expect(await open({ jar })).toEqual({ to: '/sign-in?next=allow' });
    expect(allowingCookie.options).toMatchObject({ httpOnly: true, secure: true, maxAge: 600 });
    const { session } = await someone();
    const { to } = await open({ session, search: '', jar });
    expect(jar.size).toBe(0);
    const again = new URL(to ?? '', site);
    expect([again.pathname, Object.fromEntries(again.searchParams)]).toEqual(['/allow', asks]);
    expect(await asking({ session, search: again.search })).toMatchObject({ assistant: 'ChatGPT' });
    expect(await open({ session, search: '', jar })).toEqual({ returned: { asking: null } });
  });

  it.each(['a'.repeat(2042), '/'.repeat(680)])('keeps the longest state we take', async (state) => {
    const jar = new Map<string, string>();
    const search = `?${new URLSearchParams({ ...asks, state }).toString()}`;
    expect(await open({ jar, search })).toEqual({ to: '/sign-in?next=allow' });
    // Browsers drop a cookie whose name and value are over 4096 bytes together.
    expect(allowingCookie.name.length + (jar.get(allowingCookie.name)?.length ?? 0)).toBeLessThan(
      4096,
    );
  });

  it('checks what the cookie has as if it was asked', async () => {
    const { session } = await someone();
    for (const kept of [query({ redirect_uri: 'https://evil.example/' }).slice(1), 'nothing', '']) {
      const value = Buffer.from(kept).toString('base64url');
      const jar = new Map([[allowingCookie.name, value]]);
      expect(await open({ session, search: '', jar })).toEqual({ returned: { asking: null } });
      expect(jar.size).toBe(0);
    }
  });

  it('is needed to send the form too', async () => {
    const jar = new Map<string, string>();
    expect(await allow({ jar })).toEqual({ to: '/sign-in?next=allow' });
    expect(jar.has(allowingCookie.name)).toBe(true);
  });

  it('can be with another account, which signs this one out', async () => {
    const { session } = await someone();
    const jar = new Map<string, string>();
    const event = eventOf({ session, jar });
    expect(await outcome(() => actions.other(event))).toEqual({ to: '/sign-in?next=allow' });
    expect(jar.has(allowingCookie.name)).toBe(true);
    const { rows } = await context.db.$client.query('select 1 from auth.sessions where id = $1', [
      session.id,
    ]);
    expect(rows).toEqual([]);
    const { to } = await open({ search: '', jar });
    expect(to).toContain('/allow?');
  });
});

describe('from the page to the tasks (ADR-0053)', () => {
  /** What the assistant's server gets from one of our addresses. */
  const asked = async (post: typeof tokens | typeof mcp, path: string, init: RequestInit) => {
    const url = new URL(path, site);
    const request = new Request(url, { method: 'POST', ...init });
    const event = { request, url, locals: { flags: on } };
    const response = await (post as (event: unknown) => Promise<Response>)(event);
    return { status: response.status, text: await response.text() };
  };
  const token = async (fields: Record<string, string>) => {
    const { status, text } = await asked(tokens, '/oauth/token', {
      headers: { 'content-type': tokenRequest },
      body: new URLSearchParams({ client_id: chatgpt.clientId, ...fields }).toString(),
    });
    return { status, body: JSON.parse(text) as Record<string, unknown> };
  };
  const tools = (key: unknown) =>
    asked(mcp, '/mcp', {
      headers: {
        authorization: `Bearer ${String(key)}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });

  it('exchanges the code, asks with the token, renews it, and stops once it is ended', async () => {
    const { session } = await someone();
    const { to } = await allow({ session });
    const code = new URL(to ?? '').searchParams.get('code') ?? '';
    const first = await token({ grant_type: 'authorization_code', code, code_verifier: verifier });
    expect(first).toMatchObject({ status: 200, body: { token_type: 'Bearer', expires_in: 3600 } });
    const { status, text } = await tools(first.body.access_token);
    expect(status).toBe(200);
    expect(text).toContain('my_tasks');
    expect(text).not.toContain('mark_done');
    const renewal = { refresh_token: String(first.body.refresh_token) };
    const next = await token({ grant_type: 'refresh_token', ...renewal });
    expect((await tools(next.body.access_token)).status).toBe(200);
    const [key] = await keysOf(session);
    await endAccessKey(context, session, { key: key?.id });
    expect((await tools(next.body.access_token)).status).toBe(401);
    expect(
      await token({ grant_type: 'refresh_token', refresh_token: String(next.body.refresh_token) }),
    ).toEqual({ status: 400, body: { error: 'invalid_grant' } });
  });
});

describe('allowing (ADR-0053 §3, §4)', () => {
  it('connects what the page shows, and goes back with a code that works', async () => {
    const { session } = await someone();
    const { to } = await allow({ session });
    const back = new URL(to ?? '');
    expect(back.origin + back.pathname).toBe(chatgpt.returnTo);
    const { code, ...rest } = Object.fromEntries(back.searchParams);
    expect(rest).toEqual({ state: asks.state, iss: site });
    expect(await keysOf(session)).toMatchObject([{ assistant: 'chatgpt', mayMark: false }]);
    const form = { grant_type: 'authorization_code', client_id: chatgpt.clientId };
    const sent = new URLSearchParams({ ...form, code: code ?? '', code_verifier: verifier });
    expect(await giveTokens(context, sent)).toMatchObject({ ok: true });
  });

  it('lets it mark tasks as done only with the box ticked', async () => {
    const { session } = await someone();
    await allow({ session, fields: { 'factor-password': password, mayMark: 'on' } });
    expect(await keysOf(session)).toMatchObject([{ mayMark: true }]);
  });

  it('goes by each form’s own request, also with two pages open', async () => {
    const { session } = await someone();
    const other = { client_id: claude.clientId, redirect_uri: claude.returnTo };
    await open({ session });
    await open({ session, search: query(other) });
    const { to } = await allow({ session });
    expect(to?.startsWith(`${chatgpt.returnTo}?`)).toBe(true);
    expect(await keysOf(session)).toMatchObject([{ assistant: 'chatgpt' }]);
  });

  it.each([
    ['no factor', {}, 400, 'factor'],
    ['a wrong password', { 'factor-password': 'not this one' }, 403, 'incorrect'],
  ])('refuses %s, and keeps the box as it was', async (_, fields, status, factor) => {
    const { session } = await someone();
    const { returned } = await allow({ session, fields: { ...fields, mayMark: 'on' } });
    expect(isActionFailure(returned) && [returned.status, returned.data]).toEqual([
      status,
      { change: 'assistant', factor, mayMark: true },
    ]);
    expect(await keysOf(session)).toEqual([]);
  });

  it('is not for a child, whose page only leads back', async () => {
    const id = await managedTestAccount(context.db);
    const session = await sessionOf(id);
    expect(await asking({ session })).toMatchObject({ hindrance: 'child', managed: true });
    expect(await allow({ session })).toEqual({ status: 403 });
  });

  it('says that there are too many before it takes a factor, so no recovery code is lost', async () => {
    const { id, session } = await someone();
    for (let made = 0; made < 5; made++) await giveTestAccessKey(context.db, id);
    expect(await asking({ session })).toMatchObject({ hindrance: 'too-many', max: 5 });
    const [code = ''] = await giveTestRecoveryCodes(context, id);
    const fields = { 'factor-password': 'wrong', 'factor-code': code };
    const { returned } = await allow({ session, fields });
    // A wrong password would have said so.
    expect(isActionFailure(returned) && [returned.status, returned.data]).toEqual([
      409,
      { problem: 'too-many', mayMark: false },
    ]);
  });

  it('doesn’t count the connection that it replaces', async () => {
    const { id, session } = await someone();
    for (let made = 0; made < 4; made++) await giveTestAccessKey(context.db, id);
    expect(await asking({ session })).toMatchObject({ already: false });
    await allow({ session });
    expect(await asking({ session })).toMatchObject({ hindrance: null, already: true });
    expect((await allow({ session })).to).toContain('code=');
    expect(await keysOf(session)).toHaveLength(5);
  });
});
