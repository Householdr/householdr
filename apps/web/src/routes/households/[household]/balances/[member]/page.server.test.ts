import { addAdult, createHousehold, householdBalances, membership } from '@householdr/application';
import { settableClock, whileThey } from '@householdr/application/testing';
import { createTestAccount, startTestHousehold, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The page where a head corrects a balance maps the use cases' results to the page, a redirect, form
// errors or a status (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/** Ash Lane, which Robin, a head with two factors, founded and started, with Sam. */
const household = async () => {
  const { auth, db } = test.context;
  const accountId = await createTestAccount(auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  const created = await createHousehold(
    {
      db,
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
  const member = await membership(test.context, accountId, householdId);
  if (!member) throw new Error('Not a member');
  const clock = settableClock(Temporal.Instant.from('2026-10-14T08:00:00Z'));
  const head = { db, clock, householdId, member: { ...member, twoFactor: true } };
  const sam = await addAdult(head, { name: 'Sam' });
  if (!sam.ok) throw new Error('No Sam');
  await startTestHousehold(db, householdId, '2026-10-12');
  return { head, sam: sam.memberId };
};
type Household = Awaited<ReturnType<typeof household>>;

const event = (h: Household, fields: Record<string, string> = {}, member: object = {}) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const { householdId } = h.head;
  return {
    locals: { membership: { householdId, member: { ...h.head.member, ...member } } },
    params: { household: householdId, member: h.sam },
    request: new Request('https://householdr.example.org/', { method: 'POST', body }),
  };
};

/** What `work` returns, or the status it answers with, or where it leads. */
const answer = async (work: () => unknown): Promise<unknown> => {
  try {
    const result = await work();
    return isActionFailure(result) ? { status: result.status, data: result.data } : result;
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return thrown.location;
    throw thrown;
  }
};
const opened = (e: object) => answer(() => load(e as Parameters<typeof load>[0]));
const sent = (action: keyof typeof actions, e: object) => answer(() => actions[action](e as never));

const values = { direction: 'up', points: '30', reason: 'agreed' };

describe('the page where a head corrects a balance (ADR-0002 §7)', () => {
  it('shows the member’s balance, the reasons and the limit', async () => {
    const h = await household();
    expect(await opened(event(h))).toMatchObject({
      name: 'Sam',
      own: false,
      balance: 0,
      max: 500,
    });
    const own = { ...event(h), params: { ...event(h).params, member: h.head.member.id } };
    expect(await opened(own)).toMatchObject({ name: 'Robin', own: true });
  });

  it('checks, goes back to the form, and posts once confirmed', async () => {
    const h = await household();
    const checked = (await sent('check', event(h, values))) as { check: { id: string } };
    expect(checked).toMatchObject({
      values,
      changed: false,
      check: { before: 0, after: 30, change: 30 },
    });
    expect(await sent('change', event(h, values))).toEqual({ values });
    const confirmed = { ...values, id: checked.check.id, before: '0' };
    const done = `/households/${h.head.householdId}/balances?corrected`;
    expect(await sent('confirm', event(h, confirmed))).toBe(done);
    // Sent again, it leads to the same page, and is there once.
    expect(await sent('confirm', event(h, confirmed))).toBe(done);
    expect(await householdBalances(h.head)).toMatchObject({
      members: [{ name: 'Robin' }, { name: 'Sam', balance: 30, history: [{ change: 30 }] }],
    });
  });

  it('shows the check again if the balance changed meanwhile', async () => {
    const h = await household();
    const id = crypto.randomUUID();
    expect(await sent('confirm', event(h, { ...values, id, before: '-10' }))).toMatchObject({
      changed: true,
      check: { before: 0, after: 30 },
    });
  });

  it('gives back what was filled in with what is wrong (UI-10)', async () => {
    const h = await household();
    const wrong = { direction: '', points: '', reason: '' };
    expect(await sent('check', event(h, wrong))).toEqual({
      status: 400,
      data: { values: wrong, invalid: ['direction', 'points', 'reason'] },
    });
  });

  it('is forbidden to anyone but a head with two factors, and not found outside', async () => {
    const h = await household();
    for (const member of [{ role: 'adult' }, { role: 'child' }, { twoFactor: false }] as const) {
      await whileThey(h.head, member, async () => {
        expect(await opened(event(h, {}, member))).toBe(403);
        expect(await sent('check', event(h, values, member))).toBe(403);
        expect(await sent('confirm', event(h, values, member))).toBe(403);
      });
    }
    expect(await opened({ ...event(h), locals: { membership: null } })).toBe(404);
    const elsewhere = {
      ...event(h, values),
      params: { ...event(h).params, member: h.head.householdId },
    };
    expect(await sent('check', elsewhere)).toBe(404);
  });
});
