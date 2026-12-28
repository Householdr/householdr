import { households, members, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { catalogueAreas } from '@householdr/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { addTemplates } from '../tasks/add-templates';
import { addAdult } from './add-adult';
import { accountHouseholdList } from './membership';
import { finishSetupStep, setupProgress } from './setup-steps';
import { settableFlags, startWithTask } from '../testing';

// Setting up resumes where the head left off (ADR-0007 §2, clarification), on a real database
// (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const inSetup = () => plannedHousehold(db, { started: null });

const next = async (h: PlannedHousehold, head = h.head) => {
  const result = await setupProgress(head);
  return result.ok ? result.next : result.error;
};
const finish = async (h: PlannedHousehold, step: unknown, head = h.head) => {
  const result = await finishSetupStep(head, { step });
  return result.ok ? result.next : result.error;
};
const choose = (h: PlannedHousehold, ...templates: string[]) =>
  addTemplates(h.head, {
    areaNames: { en: Object.fromEntries(catalogueAreas.map((area) => [area, area])) },
    templates: templates.map((template) => ({ template })),
  });

describe('the steps of setting up (ADR-0007 §2, clarification)', () => {
  it('begins at the members, then resumes at the first step not finished', async () => {
    const h = await inSetup();
    expect(await next(h)).toBe(2);
    expect(await finish(h, 2)).toBe(3);
    expect(await next(h)).toBe(3);
    // No task follows an outside calendar, so there is no step 5.
    expect(await finish(h, 4)).toBe(6);
    expect(await next(h)).toBe(6);
    expect(await finish(h, 6)).toBe(7);
    expect(await next(h)).toBe(7);
  });

  it('goes on by itself once tasks are chosen, even from the members, to step 5 if one follows an outside calendar', async () => {
    const h = await inSetup();
    expect(await choose(h, 'cook-dinner')).toMatchObject({ ok: true, calendarNext: false });
    expect(await next(h)).toBe(6);
    expect(await choose(h, 'bin-recycling')).toMatchObject({ ok: true, calendarNext: true });
    expect(await next(h)).toBe(5);
    expect(await finish(h, 5)).toBe(6);
    expect(await next(h)).toBe(6);
  });

  it('passes over who does what for someone alone, until someone joins (ADR-0036 §2)', async () => {
    const h = await inSetup();
    await h.inIt((tx) => tx.delete(members).where(eq(members.id, h.alex)));
    const head = { ...h.head, flags: settableFlags({ 'household-of-one': true }) };
    await finish(h, 2, head);
    expect(await finish(h, 4, head)).toBe(7);
    expect(await next(h, head)).toBe(7);
    expect(await addAdult(head, { name: 'Sam' })).toMatchObject({ ok: true });
    expect(await next(h, head)).toBe(6);
  });

  it('is kept for the household, so that any of its heads reads it and moves it on', async () => {
    const h = await inSetup();
    const other = { ...h.adult, member: { ...h.head.member, id: h.adult.member.id } };
    await finish(h, 2);
    expect(await next(h, other)).toBe(3);
    expect(await finish(h, 4, other)).toBe(6);
    expect(await next(h)).toBe(6);
  });

  it('stays where it is when a head goes on from an earlier or a later step', async () => {
    const h = await inSetup();
    // The shares, opened from the household's page: the questions and the tasks are still to come.
    expect(await finish(h, 6)).toBe(2);
    expect(await finish(h, 4)).toBe(2);
    expect(await next(h)).toBe(2);
    await finish(h, 2);
    await finish(h, 4);
    expect(await finish(h, 2)).toBe(6);
    expect(await next(h)).toBe(6);
  });

  it('resumes at step 5 once a task follows an outside calendar, also after passing over it', async () => {
    const h = await inSetup();
    await finish(h, 2);
    expect(await finish(h, 4)).toBe(6);
    await choose(h, 'bin-recycling');
    expect(await next(h)).toBe(5);
  });

  it('is for heads with two factors, and for a step that can be finished', async () => {
    const h = await inSetup();
    const notAllowed = { ok: false, error: 'not-allowed' };
    const oneFactor = { ...h.head, member: { ...h.head.member, twoFactor: false } };
    for (const context of [h.adult, oneFactor]) {
      expect(await setupProgress(context)).toEqual(notAllowed);
      expect(await finishSetupStep(context, { step: 2 })).toEqual(notAllowed);
    }
    // The answers about the home aren't kept, so step 3 ends with choosing the tasks.
    for (const step of [1, 3, 7, '2', undefined]) expect(await finish(h, step)).toBe('invalid');
    expect(await next(h)).toBe(2);
  });

  it('ends with the start, after which nothing is kept', async () => {
    const h = await inSetup();
    expect(await startWithTask(h.head, 'now')).toMatchObject({ ok: true });
    expect(await next(h)).toBe('already-started');
    expect(await finish(h, 2)).toBe('already-started');
    const oneFactor = { ...h.head, member: { ...h.head.member, twoFactor: false } };
    expect(await next(h, oneFactor)).toBe('already-started');
    expect(await finish(h, 2, oneFactor)).toBe('not-allowed');
    expect(await choose(h, 'cook-dinner')).toMatchObject({ ok: true });
    expect(
      await h.inIt((tx) => tx.select({ step: households.setupStep }).from(households)),
    ).toEqual([{ step: 2 }]);
  });

  it('is told in the list of an account’s households, to their heads only', async () => {
    const [h, started] = [await inSetup(), await plannedHousehold(db)];
    const list = async (of: PlannedHousehold, member: string) => {
      const rows = await of.inIt((tx) => tx.query.members.findMany());
      const accountId = rows.find(({ id }) => id === member)?.accountId ?? '';
      return (await accountHouseholdList({ db }, accountId)).map(({ settingUp }) => settingUp);
    };
    expect(await list(h, h.robin)).toEqual([true]);
    expect(await list(h, h.alex)).toEqual([false]);
    expect(await list(started, started.robin)).toEqual([false]);
  });
});
