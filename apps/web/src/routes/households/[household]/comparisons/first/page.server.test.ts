import {
  addAdult,
  addChild,
  addTask,
  createHousehold,
  membership,
  removeTask,
} from '@householdr/application';
import { whileThey } from '@householdr/application/testing';
import { createTestAccount, startTestHousehold, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { load as householdPage } from '../../+page.server';
import { load as memberPage } from '../../members/[member]/+page.server';
import { load as handOver } from '../../members/[member]/comparisons/+page.server';
import * as play from '../../members/[member]/comparisons/play/+page.server';
import { actions, load } from './+page.server';

// The first round of the comparison game maps its next pair to the page, and an answer or a skip to
// its result (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({
  // Keeps each pair in the domain's order (TEST-2).
  authContext: () => Promise.resolve({ ...test.context, random: { next: () => 0 } }),
}));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const flags = { onboarding: true };

/** A started household's head, as the guard leaves them in the request, and its tasks' ids. */
const founded = async (...names: string[]) => {
  const { db, auth } = test.context;
  const account = await createTestAccount(auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  const result = await createHousehold(
    {
      db,
      actor: { account, twoFactor: true },
      account: { id: account, managed: false, guardians: [] },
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
  const { householdId } = result;
  const found = await membership(test.context, account, householdId);
  if (!found) throw new Error('Not a member');
  const member = { ...found, twoFactor: true };
  const tasks: string[] = [];
  for (const name of names) {
    const added = await addTask(
      { ...test.context, householdId, member },
      { name, duration: 20, frequency: 'weekly', onMiss: 'roll over' },
    );
    if (!added.ok) throw new Error(`Not added: ${added.error}`);
    tasks.push(added.taskId);
  }
  await startTestHousehold(db, householdId, '2026-10-05');
  await addAdult({ ...test.context, householdId, member }, { name: 'Alex' });
  return { locals: { flags, membership: { householdId, member } }, tasks };
};
type Locals = Awaited<ReturnType<typeof founded>>['locals'];

/** What `run` gives, or the status or address it answers with instead. */
const outcome = async <T>(run: () => T | Promise<T>) => {
  try {
    return await run();
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return thrown.location;
    throw thrown;
  }
};
const eventOf = (locals: object, more: object = {}) => ({
  locals,
  params: { household: 'x' },
  url: new URL('https://householdr.example.org/'),
  ...more,
});

const opened = (locals: object, skipped?: string) => {
  const url = new URL('https://householdr.example.org/');
  if (skipped !== undefined) url.searchParams.set('skipped', skipped);
  return outcome(() => load(eventOf(locals, { url }) as unknown as Parameters<typeof load>[0]));
};
const answer = (locals: object, tasks: string[], harder: string) => {
  const body = new FormData();
  for (const task of tasks) body.append('tasks', task);
  body.set('harder', harder);
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  const event = eventOf(locals, { request });
  return outcome(() => actions.answer(event as unknown as Parameters<typeof actions.answer>[0]));
};
const skip = (locals: object) =>
  outcome(() => actions.skip(eventOf(locals) as unknown as Parameters<typeof actions.skip>[0]));
/** Whether the household's page offers the round. */
const offered = async (locals: Locals) => {
  const page = await householdPage(
    eventOf(locals) as unknown as Parameters<typeof householdPage>[0],
  );
  return page.firstRound;
};

describe('the first round’s page (ADR-0007 §4)', () => {
  it('asks each pair once, then says it is over, never what was answered', async () => {
    const { locals, tasks } = await founded('Dishes', 'Ironing', 'Vacuum');
    expect(await offered(locals)).toBe(true);
    for (let question = 1; question <= 3; question++) {
      const page = await opened(locals);
      if (typeof page !== 'object' || !page.next) throw new Error('Nothing asked');
      expect(page).toMatchObject({ household: 'Ash Lane', next: { question, questions: 3 } });
      const pair = page.next.pair.map(({ id }) => id);
      expect(tasks).toEqual(expect.arrayContaining(pair));
      expect(await answer(locals, pair, pair[0] ?? '')).toEqual({ answered: true });
    }
    expect(await opened(locals)).toEqual({
      household: 'Ash Lane',
      player: 'Robin',
      skipped: 0,
      next: null,
    });
    expect(await offered(locals)).toBe(false);
  });

  it('is skipped from either page, back to the household’s', async () => {
    const { locals } = await founded('Dishes', 'Ironing');
    expect(await skip(locals)).toBe('/households/x');
    expect(await offered(locals)).toBe(false);
    expect(await opened(locals)).toMatchObject({ next: null });
  });

  it('leads to the household’s page with nothing to ask', async () => {
    const { locals } = await founded('Dishes');
    expect(await offered(locals)).toBe(false);
    expect(await opened(locals)).toBe('/households/x');
  });

  it('refuses a skip that isn’t a number, and an answer that isn’t one', async () => {
    const { locals, tasks } = await founded('Dishes', 'Ironing');
    expect(await opened(locals, 'one')).toBe(400);
    const refused = await answer(locals, tasks, '');
    expect(isActionFailure(refused) && refused).toMatchObject({
      status: 400,
      data: { refused: true },
    });
  });

  it('is forbidden to a profile without an account', async () => {
    const { locals, tasks } = await founded('Dishes', 'Ironing');
    const { membership: own } = locals;
    const profile = {
      ...locals,
      membership: { ...own, member: { ...own.member, hasAccount: false } },
    };
    expect(await opened(profile)).toBe(403);
    expect(await answer(profile, tasks, tasks[0] ?? '')).toBe(403);
    expect(await skip(profile)).toBe(403);
  });

  it('isn’t there outside a household', async () => {
    const { tasks } = await founded('Dishes', 'Ironing');
    const nowhere = { flags, membership: null };
    expect(await opened(nowhere)).toBe(404);
    expect(await answer(nowhere, tasks, tasks[0] ?? '')).toBe(404);
    expect(await skip(nowhere)).toBe(404);
  });
});

describe('the first round of a child without an account (ADR-0007 §4, ADR-0010 §7)', () => {
  /** A started household with two tasks, and Mia, a child without an account, as its head. */
  const withMia = async () => {
    const { locals, tasks } = await founded('Dishes', 'Ironing');
    const consentText = { text: 'I consent.', language: 'en' as const };
    const added = await addChild(
      { ...test.context, ...locals.membership, consentText },
      { name: 'Mia', birthDate: '2018-05-01', consent: true },
    );
    if (!added.ok) throw new Error('No child');
    const page = await householdPage(
      eventOf(locals) as unknown as Parameters<typeof householdPage>[0],
    );
    const mia = page.members.find(({ name }) => name === 'Mia');
    if (!mia) throw new Error('No Mia');
    return { locals, tasks, mia: mia.id };
  };
  const at = (locals: object, member: string, more: object = {}) =>
    eventOf(locals, { params: { household: 'x', member }, ...more });
  const handedOver = (locals: object, member: string) =>
    outcome(() => handOver(at(locals, member) as unknown as Parameters<typeof handOver>[0]));
  const played = (locals: object, member: string, query = '') => {
    const url = new URL(`https://householdr.example.org/${query}`);
    return outcome(() =>
      play.load(at(locals, member, { url }) as unknown as Parameters<typeof play.load>[0]),
    );
  };
  const answered = (locals: object, member: string, tasks: string[]) => {
    const body = new FormData();
    for (const task of tasks) body.append('tasks', task);
    body.set('harder', tasks[0] ?? '');
    const request = new Request('https://householdr.example.org/', { method: 'POST', body });
    const event = at(locals, member, { request });
    return outcome(() =>
      play.actions.answer(event as unknown as Parameters<typeof play.actions.answer>[0]),
    );
  };
  /** What Mia's page says of their round. */
  const shown = async (locals: object, mia: string) => {
    const url = new URL('https://householdr.example.org/');
    const page = await outcome(() =>
      memberPage(at(locals, mia, { url }) as unknown as Parameters<typeof memberPage>[0]),
    );
    return typeof page === 'number' ? page : (page as { firstRound: unknown }).firstRound;
  };

  it('is handed over, played or stopped, and then only shown as done', async () => {
    const { locals, tasks, mia } = await withMia();
    expect(await shown(locals, mia)).toBe('offered');
    expect(await handedOver(locals, mia)).toEqual({ household: 'Ash Lane', player: 'Mia' });
    expect(await played(locals, mia)).toMatchObject({
      round: { player: 'Mia', next: { question: 1 } },
    });
    expect(await played(locals, mia, '?stopped=')).toEqual({ round: null });
    expect(await shown(locals, mia)).toBe('offered');
    expect(await answered(locals, mia, tasks)).toEqual({ answered: true });
    // Nothing of the household or of the answer reaches the child's page.
    expect(await played(locals, mia)).toEqual({ round: null });
    expect(await shown(locals, mia)).toBe('done');
    expect(await handedOver(locals, mia)).toBe(`/households/x/members/${mia}`);
  });

  it('asks for the device back when nothing is left to ask while the child has it', async () => {
    const { locals, tasks, mia } = await withMia();
    expect(await played(locals, mia)).toMatchObject({ round: { next: { question: 1 } } });
    const removed = await removeTask(
      { ...test.context, ...locals.membership },
      { taskId: tasks[0], version: 1 },
    );
    expect(removed).toMatchObject({ ok: true });
    expect(await played(locals, mia)).toEqual({ round: null });
    expect(await handedOver(locals, mia)).toBe(`/households/x/members/${mia}`);
  });

  it('is for heads only, of a member of theirs', async () => {
    const { locals, tasks, mia } = await withMia();
    const { membership: own } = locals;
    const adult = {
      ...locals,
      membership: { ...own, member: { ...own.member, role: 'adult' as const } },
    };
    const refuses = async (who: typeof locals, member: string, status: number) => {
      expect(await handedOver(who, member)).toBe(status);
      expect(await played(who, member)).toBe(status);
      expect(await answered(who, member, tasks)).toBe(status);
    };
    await whileThey({ ...test.context, ...own }, { role: 'adult' }, async () => {
      await refuses(adult, mia, 403);
      expect(await shown(adult, mia)).toBe(403);
    });
    await refuses(locals, crypto.randomUUID(), 404);
  });
});
