import {
  addTask,
  createHousehold,
  draftPlan,
  membership,
  publishPlan,
} from '@householdr/application';
import { catalogueArea, followTemplate } from '@householdr/application/testing';
import { createTestAccount, startTestHousehold, testSignInContext } from '@householdr/auth/testing';
import { isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { inLanguage } from '#lib/testing.js';
import { load } from './+page.server';

// The insights page maps the household's times to the page (TEST-4), against a real database
// (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const opened = async (locals: object) => {
  try {
    return await load({ locals } as unknown as Parameters<typeof load>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

it('shows finished weeks, with names in the reader’s language (ADR-0052 §1, ADR-0016 §6)', async () => {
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
  const { householdId } = created;
  const member = await membership(test.context, accountId, householdId);
  if (!member) throw new Error('Not a member');
  const head = { householdId, member: { ...member, twoFactor: true } };
  const context = { ...test.context, ...head };
  const areaId = await catalogueArea(context, 'kitchen');
  const oven = { name: 'Oven', duration: 45, frequency: 'weekly', onMiss: 'lapse', areaId };
  const added = await addTask(context, oven);
  if (!added.ok) throw new Error('No task');
  await followTemplate(context, added.taskId, 'clean-oven');
  // The test clock reads Thursday 8 October 2026: the household starts on the Monday after.
  await startTestHousehold(test.context.db, householdId, '2026-10-12');
  const scheduler = { ...test.context, householdId, member: 'scheduler' as const };
  await draftPlan(scheduler, { week: '2026-10-12' });
  await publishPlan(scheduler, { week: '2026-10-12' });
  const locals = { flags: { insights: true }, membership: head };
  expect(await opened(locals)).toEqual({
    weeks: [],
    sinceJoined: false,
    waits: false,
    areas: [],
    tasks: [],
  });
  test.context.clock.advance({ hours: 11 * 24 });
  const page = await opened(locals);
  if (typeof page === 'number') throw new Error(`Refused: ${String(page)}`);
  expect(page.weeks).toMatchObject([{ start: '2026-10-12', last: '2026-10-18', done: 0 }]);
  expect(page.areas).toContainEqual({ id: areaId, name: 'Kitchen', minutes: 45 });
  expect(page.tasks).toContainEqual({ id: added.taskId, name: 'Clean the oven', minutes: 45 });
  const dutch = await inLanguage('nl', () => opened(locals));
  expect(dutch).toMatchObject({
    areas: expect.arrayContaining([{ id: areaId, name: 'Keuken', minutes: 45 }]) as unknown,
    tasks: expect.arrayContaining([
      { id: added.taskId, name: 'De oven poetsen', minutes: 45 },
    ]) as unknown,
  });
  // Behind its flag (CODE-20), and for members only.
  expect(await opened({ ...locals, flags: { insights: false } })).toBe(404);
  expect(await opened({ ...locals, membership: null })).toBe(404);
});
