import { addAdult, createHousehold, membership } from '@householdr/application';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The page that sets when a member is usually here maps its use cases' results to the page, form
// errors or a status (TEST-4), against a real database (TEST-11), on Thursday 8 October 2026 (the
// test context's clock).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/** A household and its founding head, as the guard leaves them in the request, with Sam, a profile. */
const founded = async () => {
  const accountId = await createTestAccount(test.context.auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  const result = await createHousehold(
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
  if (!result.ok) throw new Error(`No household: ${result.error}`);
  const member = await membership(test.context, accountId, result.householdId);
  if (!member) throw new Error('Not a member');
  const head = { householdId: result.householdId, member: { ...member, twoFactor: true } };
  const sam = await addAdult({ ...test.context, ...head }, { name: 'Sam' });
  if (!sam.ok) throw new Error('No profile');
  return { head, sam: sam.memberId };
};

const on = { flags: { 'availability-patterns': true } };

const outcome = async <T>(work: () => Promise<T>) => {
  try {
    return await work();
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

const opened = (locals: object, member: string) =>
  outcome(async () =>
    load({ locals, params: { member } } as unknown as Parameters<typeof load>[0]),
  );

/** Sends action `name`'s form for `member` with `fields`. */
const send = (
  name: keyof typeof actions,
  locals: object,
  member: string,
  fields: Record<string, string | string[]>,
) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    for (const one of [value].flat()) body.append(key, one);
  }
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  const event = { locals, params: { member }, request };
  return outcome(async () =>
    actions[name](event as unknown as Parameters<(typeof actions)[typeof name]>[0]),
  );
};

/** The form for every other week, Friday to Friday, with the hidden fields' values too. */
const everyOther = {
  kind: 'fortnight',
  fromDay: '5',
  start: '2026-10-09',
  from: '18:00',
  toDay: '5',
  to: '18:00',
  loaded: '',
};

describe('the page of when a member is usually here (ADR-0005 §2)', () => {
  it('isn’t there while its flag is off, or for someone outside the household (CODE-20)', async () => {
    const { head, sam } = await founded();
    const off = { membership: head, flags: { 'availability-patterns': false } };
    for (const locals of [off, on]) {
      expect(await opened(locals, sam)).toBe(404);
      for (const name of ['preview', 'set', 'remove'] as const) {
        expect(await send(name, locals, sam, everyOther)).toBe(404);
      }
    }
  });

  it('offers a first pattern, shows what it means, sets it and removes it', async () => {
    const { head, sam } = await founded();
    const locals = { ...on, membership: head };
    expect(await opened(locals, sam)).toMatchObject({
      name: 'Sam',
      self: false,
      current: null,
      values: { kind: 'week', fromDay: '5', toDay: '7' },
      starts: { from: '2026-09-24', to: '2026-10-22' },
    });
    const pattern = { kind: 'fortnight', fromDay: 5, from: '18:00', toDay: 5, to: '18:00' };
    const next = expect.arrayContaining([
      {
        start: Date.parse('2026-10-09T16:00:00Z'),
        end: Date.parse('2026-10-16T16:00:00Z'),
        timeZone: 'Europe/Brussels',
      },
    ]) as unknown;
    expect(await send('preview', locals, sam, everyOther)).toMatchObject({
      values: { kind: 'fortnight', start: '2026-10-09' },
      preview: { pattern, next },
    });
    expect(await opened(locals, sam)).toMatchObject({ current: null });

    expect(await send('set', locals, sam, everyOther)).toEqual({ done: 'set' });
    const page = await opened(locals, sam);
    expect(page).toMatchObject({
      current: { pattern, next },
      values: { kind: 'fortnight', start: '2026-10-09', from: '18:00', toDay: '5', to: '18:00' },
    });
    if (typeof page !== 'object' || !page.current) throw new Error('Not set');
    const loaded = page.current.id;
    expect(await send('remove', locals, sam, { loaded })).toEqual({ done: 'removed' });
    expect(await opened(locals, sam)).toMatchObject({ current: null });
  });

  it('sets and shows the same days every week', async () => {
    const { head } = await founded();
    const locals = { ...on, membership: head };
    const fields = { ...everyOther, kind: 'days', days: ['1', '3'], from: '08:00', to: '20:00' };
    expect(await send('set', locals, head.member.id, fields)).toEqual({ done: 'set' });
    expect(await opened(locals, head.member.id)).toMatchObject({
      self: true,
      current: { pattern: { kind: 'days', days: [1, 3], from: '08:00', to: '20:00' } },
      values: { kind: 'days', days: ['1', '3'], from: '08:00', to: '20:00' },
    });
  });

  it('keeps what was entered when it is refused, with its fields, or changed since', async () => {
    const { head, sam } = await founded();
    const locals = { ...on, membership: head };
    for (const name of ['preview', 'set'] as const) {
      const refused = await send(name, locals, sam, { ...everyOther, start: '', to: '' });
      expect(isActionFailure(refused) && [refused.status, refused.data]).toMatchObject([
        400,
        { invalid: ['start', 'to'], values: { kind: 'fortnight', toDay: '5' } },
      ]);
    }
    await send('set', locals, sam, everyOther);
    // The form was loaded before that.
    const late = await send('set', locals, sam, { ...everyOther, kind: 'week', toDay: '7' });
    expect(isActionFailure(late) && [late.status, late.data]).toMatchObject([
      409,
      { conflict: true, values: { kind: 'week', toDay: '7' } },
    ]);
    const gone = await send('remove', locals, sam, { loaded: '' });
    expect(isActionFailure(gone) && gone.status).toBe(409);
  });

  it('is only for whoever manages the member’s availability (ADR-0018 §4)', async () => {
    const { head, sam } = await founded();
    const locals = {
      ...on,
      membership: { ...head, member: { ...head.member, twoFactor: false } },
    };
    const other = (await founded()).sam;
    for (const [member, status] of [
      [sam, 403],
      [other, 404],
    ] as const) {
      expect(await opened(locals, member)).toBe(status);
      for (const name of ['preview', 'set', 'remove'] as const) {
        expect(await send(name, locals, member, everyOther)).toBe(status);
      }
    }
  });
});
