import {
  acceptInvitation,
  addAdult,
  createHousehold,
  invite,
  membership,
} from '@householdr/application';
import { currentSession, signInWithPassword } from '@householdr/auth';
import { createTestAccount, testSignInContext, startTestQueue } from '@householdr/auth/testing';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions as household, load as householdLoad } from '../../../+page.server';
import { actions as stepping, load as stepDownLoad } from '../../../step-down/+page.server';
import { actions, load } from './+page.server';

// Asking a member to become head, their answer, and stepping down, mapped to the pages, a redirect
// or a refusal (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: Awaited<ReturnType<typeof startTestQueue>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const password = 'correct horse battery staple';

/**
 * Ash Lane, founded by Robin, signed in `minutesAgo` minutes ago by the test clock, as a head with
 * two factors, with Sam, who has an account, as the guard leaves them in the request.
 */
const founded = async (minutesAgo = 1) => {
  const email = `robin-${crypto.randomUUID()}@example.org`;
  const accountId = await createTestAccount(test.context.auth, { email, password });
  const signedIn = await signInWithPassword(
    test.context,
    { email, password },
    { address: '192.0.2.1', userAgent: 'Firefox' },
  );
  if (!signedIn.ok) throw new Error('Not signed in');
  const header = signedIn.cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`);
  const { session } = await currentSession(
    test.context.auth,
    new Headers({ cookie: header.join('; ') }),
  );
  if (!session) throw new Error('No session');
  const at = new Date(test.context.clock.now().subtract({ minutes: minutesAgo }).epochMilliseconds);
  await test.context.db.$client.query('update auth.sessions set created_at = $1 where id = $2', [
    at,
    session.id,
  ]);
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
  if (!created.ok) throw new Error('No household');
  const { householdId } = created;
  const member = await membership(test.context, accountId, householdId);
  if (!member) throw new Error('Not a member');
  const head = { ...member, twoFactor: true };
  const { db, clock } = test.context;
  const sam = await addAdult({ db, clock, householdId, member: head }, { name: 'Sam' });
  if (!sam.ok) throw new Error('No Sam');
  const context = { db, clock, householdId, member: head };
  const invited = await invite(context, { member: sam.memberId });
  if (!invited.ok) throw new Error('Not invited');
  const samsAccount = await createTestAccount(test.context.auth, {
    email: `sam-${crypto.randomUUID()}@example.org`,
    password,
  });
  await db.$client.query('update auth.accounts set email_verified = true where id = $1', [
    samsAccount,
  ]);
  const joined = await acceptInvitation({ ...test.context, queue }, samsAccount, invited.token);
  if (!joined.ok) throw new Error(`Not joined: ${joined.error}`);
  const samNow = await membership(test.context, samsAccount, householdId);
  if (!samNow) throw new Error('Not a member');
  const flags = { onboarding: true, 'head-proposals': true };
  const locals = { flags, session, membership: { householdId, member: head } };
  return {
    locals,
    householdId,
    sam: sam.memberId,
    samsAccount,
    samsLocals: { flags, session, membership: { householdId, member: samNow } },
  };
};

/** What `answer` gives; a redirect as where it goes, and an error as its status. */
const result = async (answer: () => unknown) => {
  try {
    return await answer();
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return { status: thrown.status, location: thrown.location };
    throw thrown;
  }
};

const form = (fields: Record<string, string>) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  return new Request('https://householdr.example.org/', { method: 'POST', body });
};

const page = (locals: object, member: string) =>
  result(() => load({ locals, params: { member } } as unknown as Parameters<typeof load>[0]));
const ask = (locals: object, household: string, member: string) =>
  result(() =>
    actions.default({ locals, params: { household, member } } as unknown as Parameters<
      typeof actions.default
    >[0]),
  );
const stepDownPage = (locals: object) =>
  result(() => stepDownLoad({ locals } as unknown as Parameters<typeof stepDownLoad>[0]));
const stepDown = (locals: object, household: string, fields: Record<string, string>) =>
  result(() =>
    stepping.default({
      ...{ locals, params: { household }, request: form(fields) },
    } as unknown as Parameters<typeof stepping.default>[0]),
  );
const householdPage = async (locals: object) => {
  const url = new URL('https://householdr.example.org/households/x');
  return householdLoad({ locals, url } as unknown as Parameters<typeof householdLoad>[0]);
};
const send = (
  name: 'answerHeadProposal' | 'withdrawHeadProposal',
  locals: object,
  fields: Record<string, string>,
) =>
  result(() =>
    household[name]({ locals, request: form(fields) } as unknown as Parameters<
      (typeof household)['answerHeadProposal']
    >[0]),
  );

describe('asking a member to become head (ADR-0010 §3)', () => {
  it('asks a head to confirm, then asks the member, whom the household lists as asked', async () => {
    const { locals, householdId, sam, samsLocals } = await founded();
    expect(await page(locals, sam)).toEqual({ household: 'Ash Lane', name: 'Sam', confirm: false });
    expect(await ask(locals, householdId, sam)).toEqual({
      status: 303,
      location: `/households/${householdId}?proposed`,
    });
    const { askedAsHead } = await householdPage(samsLocals);
    if (!askedAsHead) throw new Error('Not asked');
    expect(askedAsHead).toMatchObject({ by: 'Robin', stepsDown: false, needsTwoFactors: true });
    const { proposal } = askedAsHead;
    const accepting = await send('answerHeadProposal', samsLocals, { proposal, answer: 'accept' });
    expect(accepting).toMatchObject({ status: 409, data: { proposal: 'two-factors' } });
    expect(await send('answerHeadProposal', samsLocals, { proposal, answer: 'x' })).toMatchObject({
      status: 400,
      data: { proposal: 'invalid' },
    });
    // Only heads withdraw it.
    expect(await send('withdrawHeadProposal', samsLocals, { proposal, member: sam })).toBe(403);
    expect(await send('withdrawHeadProposal', locals, { proposal, member: sam })).toEqual({
      withdrawn: sam,
    });
    const declining = await send('answerHeadProposal', samsLocals, { proposal, answer: 'decline' });
    expect(declining).toMatchObject({ status: 409, data: { proposal: 'gone' } });
  });

  it('asks to confirm it’s them first after an old sign-in (ADR-0010 §6)', async () => {
    const { locals, householdId, sam } = await founded(11);
    expect(await page(locals, sam)).toMatchObject({ confirm: true });
    expect(await ask(locals, householdId, sam)).toEqual({
      status: 303,
      location: `/households/${householdId}/members/${sam}/propose`,
    });
    expect(await stepDownPage(locals)).toMatchObject({ confirm: true });
    expect(await stepDown(locals, householdId, { expected: 'successor', successor: sam })).toEqual({
      status: 303,
      location: `/households/${householdId}/step-down`,
    });
  });

  it('is only for heads, about a member of the household', async () => {
    const { locals, householdId, sam, samsLocals } = await founded();
    expect(await page(samsLocals, locals.membership.member.id)).toBe(403);
    expect(await ask(samsLocals, householdId, locals.membership.member.id)).toBe(403);
    expect(await page(locals, crypto.randomUUID())).toBe(404);
    expect(await ask(locals, householdId, crypto.randomUUID())).toBe(404);
    expect(await stepDownPage(samsLocals)).toBe(403);
    expect(await stepDown(samsLocals, householdId, { expected: 'at once' })).toBe(403);
    expect((await householdPage(samsLocals)).mayStepDown).toBe(false);
    expect(await page(locals, sam)).toMatchObject({ name: 'Sam' });
  });

  it('doesn’t exist without its flag (CODE-20)', async () => {
    const { locals, householdId, sam } = await founded();
    const off = { ...locals, flags: { onboarding: true, 'head-proposals': false } };
    expect(await page(off, sam)).toBe(404);
    expect(await ask(off, householdId, sam)).toBe(404);
    expect(await stepDownPage(off)).toBe(404);
    expect(await stepDown(off, householdId, { expected: 'at once' })).toBe(404);
    expect(await send('answerHeadProposal', off, { proposal: sam, answer: 'accept' })).toBe(404);
    expect(await send('withdrawHeadProposal', off, { proposal: sam, member: sam })).toBe(404);
    expect(await householdPage(off)).toMatchObject({ askedAsHead: null, mayStepDown: false });
  });
});

describe('stepping down (ADR-0018 §4, clarification)', () => {
  it('asks the last head who becomes head, whom the household then lists as asked', async () => {
    const { locals, householdId, sam } = await founded();
    expect(await stepDownPage(locals)).toEqual({
      household: 'Ash Lane',
      expected: 'successor',
      successors: [{ id: sam, name: 'Sam' }],
      needsTwoFactors: false,
      waitDays: null,
      confirm: false,
    });
    expect(await stepDown(locals, householdId, { expected: 'successor' })).toMatchObject({
      status: 409,
      data: { problem: 'successor', successor: null },
    });
    expect(await stepDown(locals, householdId, { expected: 'at once' })).toMatchObject({
      status: 409,
      data: { problem: 'changed' },
    });
    expect(await stepDown(locals, householdId, {})).toMatchObject({ status: 400 });
    expect(await stepDown(locals, householdId, { expected: 'successor', successor: sam })).toEqual({
      status: 303,
      location: `/households/${householdId}?proposed`,
    });
    const { members } = await householdPage(locals);
    expect(members.find(({ id }) => id === sam)?.headProposal).toEqual({
      id: expect.any(String) as string,
      stepsDown: true,
    });
  });

  it('is at once while another head remains', async () => {
    const { locals, householdId, sam, samsAccount, samsLocals } = await founded();
    await ask(locals, householdId, sam);
    await test.context.db.$client.query(
      'update auth.accounts set two_factor_enabled = true where id = $1',
      [samsAccount],
    );
    const proposal = (await householdPage(samsLocals)).askedAsHead?.proposal ?? '';
    expect(await send('answerHeadProposal', samsLocals, { proposal, answer: 'accept' })).toEqual({
      proposal: 'accepted',
    });
    expect(await stepDownPage(locals)).toMatchObject({ expected: 'at once', successors: [] });
    expect(await stepDown(locals, householdId, { expected: 'at once' })).toEqual({
      status: 303,
      location: `/households/${householdId}?stepped-down`,
    });
  });
});
