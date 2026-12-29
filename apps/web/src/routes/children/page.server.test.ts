import {
  accountOf,
  addChild,
  askGuardians,
  askToDeleteProfile,
  createHousehold,
  membership,
  type JobQueue,
} from '@householdr/application';
import { managedTestAccount, onlyGuardian, recordingLogger } from '@householdr/application/testing';
import type { PasskeysContext, Session } from '@householdr/auth';
import {
  createTestAccount,
  passkeyInsteadOfPassword,
  startTestQueue,
  testSessionOf,
  testSignInContext,
} from '@householdr/auth/testing';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { load as security } from '../security/+page.server';
import { actions, load } from './+page.server';

// The guardian's page of their children's devices (ADR-0010 §7, ADR-0018 §6), against a real
// database (TEST-11).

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

const released = { 'sign-in': true, 'children-accounts': true, 'two-factor': false };
let next = 0;

/** An adult signed in, with two factors unless said otherwise. */
const adult = async ({ twoFactor = true } = {}) => {
  const email = `guardian-${String(++next)}@example.org`;
  const id = await createTestAccount(context.auth, { email, password: 'correct horse battery' });
  if (twoFactor) {
    await passkeyInsteadOfPassword(context, id);
  }
  return (await testSessionOf(context.auth, id)).session;
};

/** What a route gives `session`, sending `fields` as a form, or the status or address it ends in. */
const given = async (
  route: (event: never) => unknown,
  session: Session | null,
  fields: Record<string, string> = {},
  flags: Record<string, boolean> = released,
) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const url = new URL('https://householdr.example.org/children');
  const request = new Request(url, { method: 'POST', body });
  try {
    return await route({
      locals: { flags, session },
      url,
      request,
      cookies: { get: () => undefined },
    } as never);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return thrown.location;
    throw thrown;
  }
};

/** Mia, guarded by `guardian`, signed in on one device. */
const mia = async (guardian: Session) => {
  const child = await managedTestAccount(context.db, { guardians: [guardian.accountId] });
  const { session } = await testSessionOf(context.auth, child);
  return { child, session };
};

interface Shown {
  children: { passkeys: { id: string }[] }[];
}

describe('the devices of a guardian’s children', () => {
  it('are shown, signed out and lose their passkey', async () => {
    const robin = await adult();
    const { child, session } = await mia(robin);
    const page = await given(load, robin);
    expect(page).toMatchObject({
      children: [{ id: child, name: 'Mia', devices: [{ id: session.id }] }],
      ...{ guards: true, waitDays: null },
    });
    const passkey = (page as Shown).children[0]?.passkeys[0]?.id ?? '';
    const device = { child, session: session.id };
    expect(await given(actions.signOutDevice, robin, device)).toEqual({ done: 'signed-out' });
    expect(await given(actions.signOutDevice, robin, device)).toMatchObject({
      ...{ status: 404, data: { done: 'not-found' } },
    });
    const key = { child, passkey };
    expect(await given(actions.removePasskey, robin, key)).toEqual({ done: 'passkey-removed' });
    expect(await given(actions.removePasskey, robin, key)).toMatchObject({
      ...{ status: 404, data: { done: 'passkey-not-found' } },
    });
    expect(await given(load, robin)).toMatchObject({ children: [{ devices: [], passkeys: [] }] });
  });

  it('are nobody else’s, and wait for two factors (TEST-4)', async () => {
    const robin = await adult();
    const { child, session } = await mia(robin);
    const device = { child, session: session.id };
    const other = await adult();
    expect(await given(load, other)).toMatchObject({ children: [], guards: false });
    expect(await given(actions.signOutDevice, other, device)).toBe(403);
    expect(await given(load, session)).toBe(403);
    expect(await given(load, null)).toBe('/sign-in');
    const pending = await adult({ twoFactor: false });
    const { child: theirs } = await mia(pending);
    const waiting = { children: [], guards: true };
    expect(await given(load, pending)).toMatchObject({ ...waiting, twoFactorOffered: false });
    // Turning it on is offered once it is released (CODE-20, ADR-0037 §1).
    const on = { ...released, 'two-factor': true };
    expect(await given(load, pending, {}, on)).toMatchObject({
      ...waiting,
      twoFactorOffered: true,
    });
    // But that a child takes the account over is said to every guardian (ADR-0043 §3).
    await context.db.$client.query(
      `insert into auth.take_overs (account_id, email, started_at)
       values ($1, 'mia@example.org', '2026-10-08T10:00:00Z')`,
      [theirs],
    );
    const takingOver = [{ id: theirs, name: 'Mia', day: '2026-10-15', state: 'open' }];
    expect(await given(load, pending)).toMatchObject({ ...waiting, takingOver });
    // And each of them, but nobody else, has it checked, also without two factors.
    const report = (as: Parameters<typeof given>[1], of = theirs) =>
      given(actions.reportTakeOver, as, { child: of });
    expect(await report(other)).toBe(403);
    expect(await report(pending, 'nobody')).toBe(403);
    expect(await report(pending)).toEqual({ done: 'take-over-reported' });
    expect(await given(load, pending)).toMatchObject({
      takingOver: [{ id: theirs, state: 'checking' }],
    });
    await context.db.$client.query(
      'update auth.take_overs set approved_at = reported_at where account_id = $1',
      [theirs],
    );
    expect(await report(pending)).toMatchObject({
      ...{ status: 409, data: { done: 'take-over-checked' } },
    });
    await context.db.$client.query('delete from auth.take_overs where account_id = $1', [theirs]);
    expect(await report(pending)).toMatchObject({
      ...{ status: 409, data: { done: 'take-over-not-open' } },
    });
  });

  it('aren’t released: only that a child takes the account over, to report (CODE-20, ADR-0043 §3)', async () => {
    const robin = await adult();
    const { child, session } = await mia(robin);
    const off = { ...released, 'children-accounts': false };
    expect(await given(load, robin, {}, off)).toBe(404);
    await context.db.$client.query(
      `insert into auth.take_overs (account_id, email, started_at)
       values ($1, 'mia@example.org', '2026-10-08T10:00:00Z')`,
      [child],
    );
    const nothing = { children: [], requests: [] };
    expect(await given(load, robin, {}, off)).toMatchObject({
      ...nothing,
      takingOver: [{ id: child, state: 'open' }],
    });
    expect(await given(load, await adult(), {}, off)).toBe(404);
    expect(await given(actions.reportTakeOver, await adult(), { child }, off)).toBe(403);
    expect(await given(actions.reportTakeOver, robin, { child }, off)).toEqual({
      done: 'take-over-reported',
    });
    expect(await given(load, robin, {}, off)).toMatchObject({
      ...nothing,
      takingOver: [{ id: child, state: 'checking' }],
    });
    const device = { child, session: session.id };
    expect(await given(actions.signOutDevice, robin, device, off)).toBe(404);
  });

  it('come with what the guardians decide together, to answer or withdraw (ADR-0033)', async () => {
    const [robin, sam] = [await adult(), await adult()];
    for (const { id } of [robin, sam]) {
      // Signed in here, not from another device, which would have to be confirmed first.
      await context.db.$client.query('update auth.sessions set approved = false where id = $1', [
        id,
      ]);
    }
    const guardians = [robin.accountId, sam.accountId];
    const child = await managedTestAccount(context.db, { guardians });
    const ask = async () => {
      const asking = { ...context, account: robin.accountId, recentSignIn: true };
      expect(await askGuardians(asking, { kind: 'account.delete', child })).toEqual({ ok: true });
      const page = (await given(load, robin)) as { requests: { id: string }[] };
      return page.requests[0]?.id ?? '';
    };
    const first = await ask();
    const shown = { id: first, child: 'Mia', kind: 'account.delete', birthDate: null, daysLeft: 7 };
    expect(await given(load, robin)).toMatchObject({ requests: [{ ...shown, own: true }] });
    expect(await given(load, sam)).toMatchObject({
      requests: [{ ...shown, own: false, agreed: false }],
    });
    const gone = { status: 404, data: { done: 'request-gone' } };
    const yes = { request: first, answer: 'yes' };
    // Neither theirs to answer, nor to withdraw.
    expect(await given(actions.answerRequest, robin, yes)).toMatchObject(gone);
    expect(await given(actions.withdrawRequest, sam, yes)).toMatchObject(gone);
    expect(await given(actions.withdrawRequest, robin, yes)).toEqual({ done: 'request-withdrawn' });
    expect(await given(actions.answerRequest, sam, yes)).toMatchObject(gone);
    // Not while the child takes the account over, which each guardian sees (ADR-0043 §3, §5).
    const waits = await ask();
    await context.db.$client.query(
      `insert into auth.take_overs (account_id, email, started_at)
       values ($1, 'mia@example.org', '2026-10-08T10:00:00Z')`,
      [child],
    );
    const agrees = { request: waits, answer: 'yes' };
    expect(await given(actions.answerRequest, sam, agrees)).toMatchObject({
      ...{ status: 409, data: { done: 'request-taking-over' } },
    });
    for (const guardian of [robin, sam]) {
      expect(await given(load, guardian)).toMatchObject({
        takingOver: [{ id: child, name: 'Mia', day: '2026-10-15' }],
        requests: [{ id: waits, takingOver: true }],
      });
    }
    await context.db.$client.query('delete from auth.take_overs where account_id = $1', [child]);
    expect(await given(load, sam)).toMatchObject({ takingOver: [] });
    const no = { request: waits, answer: 'no' };
    expect(await given(actions.answerRequest, sam, no)).toEqual({ done: 'request-refused' });
    const last = { request: await ask(), answer: 'yes' };
    expect(await given(actions.answerRequest, sam, last)).toEqual({ done: 'account-deleted' });
    expect(await given(load, sam)).toMatchObject({ children: [], requests: [] });
  });

  it('come with the household of a profile only for its members (ADR-0018 §6)', async () => {
    const [robin, sam] = [await adult(), await adult()];
    const { db, clock } = context;
    const created = await createHousehold(
      {
        ...{ db, actor: { account: robin.accountId, twoFactor: true } },
        account: await accountOf(db, robin.accountId),
      },
      {
        ...{ name: 'Oak Road', headName: 'Robin', country: 'BE', timeZone: 'Europe/Brussels' },
        ...{ language: 'en', weekStartDay: 1, adult: true },
      },
    );
    if (!created.ok) throw new Error('No household');
    const { householdId } = created;
    const member = await membership(context, robin.accountId, householdId);
    if (!member) throw new Error('No head');
    const byRobin = { db, clock, householdId, member };
    const consentText = { text: 'I consent.', language: 'en' };
    const input = { name: 'Kim', birthDate: '2016-03-01', consent: true };
    const kim = await addChild({ ...byRobin, consentText }, input);
    if (!kim.ok) throw new Error('No Kim');
    await onlyGuardian(db, { householdId, child: kim.memberId, account: sam.accountId });
    const asks = { ...context, account: robin.accountId };
    expect(
      await askToDeleteProfile({ ...byRobin, recentSignIn: true, asks }, { member: kim.memberId }),
    ).toEqual({ ok: true });
    const asked = { child: 'Kim', kind: 'profile.delete' };
    expect(await given(load, robin)).toMatchObject({
      requests: [{ ...asked, own: true, household: 'Oak Road' }],
    });
    // Sam guards Kim, but isn't in the household: nothing on the page tells which it is.
    const page = await given(load, sam);
    expect(page).toMatchObject({ requests: [{ ...asked, own: false, household: null }] });
    const sent = JSON.stringify(page);
    for (const secret of ['Oak Road', householdId, kim.memberId, robin.accountId, 'Robin']) {
      expect(sent).not.toContain(secret);
    }
  });

  it('are linked from the guardian’s security page, once released (CODE-20)', async () => {
    const robin = await adult();
    await mia(robin);
    expect(await given(security, robin)).toMatchObject({ guards: true });
    expect(await given(security, await adult())).toMatchObject({ guards: false });
    const off = { ...released, 'children-accounts': false };
    expect(await given(security, robin, {}, off)).toMatchObject({ guards: false });
    expect(await given(load, robin, {}, off)).toBe(404);
    expect(await given(actions.signOutDevice, robin, {}, off)).toBe(404);
  });
});
