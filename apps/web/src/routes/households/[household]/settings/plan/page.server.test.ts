import { createHousehold, membership } from '@householdr/application';
import { startWithTask } from '@householdr/application/testing';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The page maps how the household's weeks are planned, and its changes, to the page, a failure or a
// status (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/** A household and its head with two factors, as the guard leaves them in the request. */
const headOf = async () => {
  const accountId = await createTestAccount(test.context.auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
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
  const member = await membership(test.context, accountId, created.householdId);
  if (!member) throw new Error('Not a member');
  return {
    flags: { 'plan-settings': true },
    membership: { householdId: created.householdId, member: { ...member, twoFactor: true } },
  };
};

const statusOf = async <T>(result: Promise<T> | T) => {
  try {
    return await result;
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};
const opened = (locals: object) =>
  statusOf(load({ locals } as unknown as Parameters<typeof load>[0]));
const saved = (locals: object, fields: Record<string, string>) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  return statusOf(
    actions.save({ locals, request } as unknown as Parameters<typeof actions.save>[0]),
  );
};

const form = { draft: '48', publish: '12', rebalance: 'normal', version: '1' };

describe('the page on how weeks are planned (ADR-0006 §2, ADR-0002 §3)', () => {
  it('shows a head the settings, and saves a change', async () => {
    const head = await headOf();
    expect(await opened(head)).toEqual({
      settings: { weekStart: 1, draft: 48, publish: 12, rebalance: 'normal', version: 1 },
      oddWeek: null,
      live: ['household', 'plan'],
    });
    const wanted = { weekStart: '7', draft: '96', publish: '24', rebalance: 'slow', version: '1' };
    expect(await saved(head, wanted)).toEqual({ saved: true });
    expect(await opened(head)).toMatchObject({
      settings: { weekStart: 7, draft: 96, publish: 24, rebalance: 'slow', version: 2 },
    });
  });

  it('keeps what a form without them leaves out (ADR-0036 §3)', async () => {
    const head = await headOf();
    expect(await saved(head, { draft: '72', version: '1' })).toEqual({ saved: true });
    expect(await opened(head)).toMatchObject({
      settings: { draft: 72, publish: 12, rebalance: 'normal' },
    });
  });

  it('says which week another start day lengthens or shortens (ADR-0006 §1)', async () => {
    const head = await headOf();
    await startWithTask({ ...test.context, ...head.membership }, 'week start');
    expect(await saved(head, { ...form, weekStart: '4' })).toEqual({ saved: true });
    expect(await opened(head)).toMatchObject({ oddWeek: { days: 10, fixed: false } });
  });

  it('is forbidden to anyone but a head', async () => {
    const head = await headOf();
    const member = { ...head.membership.member, role: 'adult' };
    const adult = { ...head, membership: { ...head.membership, member } };
    expect(await opened(adult)).toBe(403);
    expect(await saved(adult, form)).toBe(403);
  });

  it('is not found while its flag is off, nor outside a household (CODE-20)', async () => {
    const head = await headOf();
    for (const locals of [
      { ...head, flags: { 'plan-settings': false } },
      { ...head, membership: null },
    ]) {
      expect(await opened(locals)).toBe(404);
      expect(await saved(locals, form)).toBe(404);
    }
  });

  it('keeps what was entered, and says which fields aren’t valid (UI-10)', async () => {
    const head = await headOf();
    const entered = { ...form, draft: '', rebalance: 'fast', publish: '13' };
    const refused = await saved(head, entered);
    expect(isActionFailure(refused) && refused).toMatchObject({
      status: 400,
      data: { values: { ...entered, version: 1 }, invalid: ['draft', 'publish'] },
    });
  });

  it('keeps what was entered on a conflict, at the current version (ADR-0019 §5)', async () => {
    const head = await headOf();
    await saved(head, { ...form, publish: '6' });
    const late = await saved(head, { ...form, draft: '72' });
    expect(isActionFailure(late) && late).toMatchObject({
      status: 409,
      data: {
        values: { ...form, draft: '72', version: 2 },
        conflict: { current: { draft: 48, publish: 6, version: 2 }, changedBy: 'Robin' },
      },
    });
  });
});
