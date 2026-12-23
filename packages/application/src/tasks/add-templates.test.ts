import {
  accounts,
  areas,
  households,
  inHousehold,
  passkeys,
  tasks,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHousehold } from '../households/create-household';
import { membership } from '../households/membership';
import { planningOf } from '../plans/planning';
import { areaNamesByLanguage as areaNames, settableClock, lockWaits } from '../testing';
import { addTemplates } from './add-templates';
import { addArea, renameArea } from './areas';
import { editTask } from './edit-task';
import { taskToEdit } from './task-to-edit';

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

let next = 0;
/** Thursday 8 October 2026, 10:00 in Brussels. */
const morning = Temporal.Instant.from('2026-10-08T08:00:00Z');

/**
 * A household in Brussels in `language`, and its founding head with two factors, as the guard
 * finds them.
 */
const founded = async (language: 'en' | 'nl' = 'en') => {
  const [account] = await db
    .insert(accounts)
    .values({ name: 'Robin', email: `robin-${String(++next)}@example.org`, culture: 'en-BE' })
    .returning({ id: accounts.id });
  if (!account) throw new Error('No account');
  await db.insert(passkeys).values({
    userId: account.id,
    publicKey: 'a-key',
    credentialID: `credential-${String(++next)}`,
    counter: 0,
    deviceType: 'singleDevice',
    backedUp: false,
  });
  const result = await createHousehold(
    {
      db,
      actor: { account: account.id, twoFactor: true },
      account: { id: account.id, managed: false, guardians: [] },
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
  if (!result.ok) throw new Error(`Not created: ${result.error}`);
  // In Dutch, as a household can be once Dutch is offered (ADR-0016 §1, §2).
  await inHousehold(db, result.householdId, (tx) => tx.update(households).set({ language }));
  const clock = settableClock(morning);
  const member = await membership({ db, clock }, account.id, result.householdId);
  if (!member) throw new Error('Not a member');
  return {
    db,
    clock,
    householdId: result.householdId,
    member,
    areaNames,
  };
};

type Head = Awaited<ReturnType<typeof founded>>;

/** Adds `templates`, each without saying when it was last done, and gives the copies' ids. */
const added = async (head: Head, ...templates: string[]) => {
  const result = await addTemplates(head, {
    templates: templates.map((template) => ({ template })),
    areaNames: head.areaNames,
  });
  if (!result.ok) throw new Error(`Not added: ${result.error}`);
  return result.taskIds;
};

/** The household's tasks and areas as stored. */
const stored = (head: Head) =>
  inHousehold(db, head.householdId, async (tx) => ({
    tasks: await tx
      .select({
        id: tasks.id,
        name: tasks.name,
        template: tasks.template,
        areaId: tasks.areaId,
      })
      .from(tasks),
    areas: await tx
      .select({ id: areas.id, name: areas.name, template: areas.template })
      .from(areas),
  }));

/** The task `taskId` as its page shows it. */
const shown = async (head: Head, taskId: string) => {
  const result = await taskToEdit(head, { taskId });
  if (!result.ok) throw new Error(`Not shown: ${result.error}`);
  return result.task;
};

describe('addTemplates (ADR-0007 §6)', () => {
  it('adds a template’s copy, named by its template, with its seeds and schedule', async () => {
    const head = await founded();
    const [oven] = await added(head, 'clean-oven');
    if (!oven) throw new Error('No copy');
    const { tasks: rows } = await stored(head);
    expect(rows).toEqual([
      { id: oven, name: null, template: 'clean-oven', areaId: expect.any(String) as string },
    ]);
    expect(await shown(head, oven)).toMatchObject({
      template: 'clean-oven',
      duration: 45,
      minimumAge: 14,
      frequency: 'since-last-done',
      every: { count: 3, unit: 'months' },
      onMiss: 'roll over',
    });
  });

  it('puts copies in one area for their catalogue area, which stays theirs once renamed', async () => {
    const head = await founded();
    const [dinner, oven] = await added(head, 'cook-dinner', 'clean-oven');
    const first = await stored(head);
    expect(first.areas).toEqual([
      { id: expect.any(String) as string, name: null, template: 'kitchen' },
    ]);
    const [kitchen] = first.areas;
    if (!kitchen) throw new Error('No area');
    expect(first.tasks.map(({ id, areaId }) => [id, areaId])).toEqual(
      expect.arrayContaining([
        [dinner, kitchen.id],
        [oven, kitchen.id],
      ]),
    );
    await renameArea(head, { areaId: kitchen.id, name: 'Kookhoek', areaNames });
    const [fridge] = await added(head, 'clean-fridge');
    const second = await stored(head);
    expect(second.areas).toEqual([{ id: kitchen.id, name: 'Kookhoek', template: 'kitchen' }]);
    expect(second.tasks.find(({ id }) => id === fridge)?.areaId).toBe(kitchen.id);
  });

  it('puts a copy in the household’s own area of its area’s name in the household’s language', async () => {
    const dutch = await founded('nl');
    await addArea(dutch, { name: 'keuken', areaNames });
    await added(dutch, 'clean-oven');
    const inOwn = await stored(dutch);
    expect(inOwn.areas).toEqual([
      { id: expect.any(String) as string, name: 'keuken', template: null },
    ]);
    expect(inOwn.tasks[0]?.areaId).toBe(inOwn.areas[0]?.id);
  });

  it('matches by the names in the household’s language, not another it is given', async () => {
    // "Kitchen" is the English name, which isn't this household's language.
    const dutch = await founded('nl');
    await addArea(dutch, { name: 'Kitchen', areaNames });
    await added(dutch, 'clean-oven');
    const { areas: both } = await stored(dutch);
    expect(both).toEqual(
      expect.arrayContaining([
        { id: expect.any(String) as string, name: 'Kitchen', template: null },
        { id: expect.any(String) as string, name: null, template: 'kitchen' },
      ]),
    );
    expect(both).toHaveLength(2);
  });

  it('waits for an area added at the same moment, and joins it (CODE-3)', async () => {
    const dutch = await founded('nl');
    let adding: ReturnType<typeof addTemplates> | undefined;
    await inHousehold(db, dutch.householdId, async (tx) => {
      // As adding an area does: the household's lock, then the area.
      await planningOf(tx, { lock: true });
      await tx.insert(areas).values({ householdId: dutch.householdId, name: 'Keuken' });
      adding = addTemplates(dutch, { templates: [{ template: 'clean-oven' }], areaNames });
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
    });
    expect(await adding).toMatchObject({ ok: true });
    const { areas: one, tasks: copies } = await stored(dutch);
    expect(one).toEqual([{ id: expect.any(String) as string, name: 'Keuken', template: null }]);
    expect(copies[0]?.areaId).toBe(one[0]?.id);
  });

  it('adds one catalogue area for copies added at the same moment (CODE-3)', async () => {
    const dutch = await founded('nl');
    await Promise.all([added(dutch, 'clean-oven'), added(dutch, 'clean-fridge')]);
    const { areas: one, tasks: copies } = await stored(dutch);
    expect(one).toEqual([{ id: expect.any(String) as string, name: null, template: 'kitchen' }]);
    expect(copies.map(({ areaId }) => areaId)).toEqual([one[0]?.id, one[0]?.id]);
  });

  it('matches and adds areas in its own household only (ADR-0001 §1)', async () => {
    const neighbour = await founded('nl');
    await addArea(neighbour, { name: 'Keuken', areaNames });
    const dutch = await founded('nl');
    await added(dutch, 'clean-oven');
    expect((await stored(dutch)).areas).toEqual([
      { id: expect.any(String) as string, name: null, template: 'kitchen' },
    ]);
    expect(await stored(neighbour)).toEqual({
      tasks: [],
      areas: [{ id: expect.any(String) as string, name: 'Keuken', template: null }],
    });
  });

  it('puts a copy in an area from the catalogue a head renamed to its area’s name', async () => {
    const dutch = await founded('nl');
    await added(dutch, 'change-bedding');
    const [bedrooms] = (await stored(dutch)).areas;
    if (!bedrooms) throw new Error('No area');
    await renameArea(dutch, { areaId: bedrooms.id, name: 'Keuken', areaNames });
    const [oven] = await added(dutch, 'clean-oven');
    const { areas: one, tasks: copies } = await stored(dutch);
    expect(one).toEqual([{ id: bedrooms.id, name: 'Keuken', template: 'bedrooms' }]);
    expect(copies.find(({ id }) => id === oven)?.areaId).toBe(bedrooms.id);
  });

  it('puts a copy in its own area from the catalogue before another of its area’s name', async () => {
    const dutch = await founded('nl');
    await added(dutch, 'change-bedding', 'clean-oven');
    const { areas: both } = await stored(dutch);
    const bedrooms = both.find(({ template }) => template === 'bedrooms');
    const kitchen = both.find(({ template }) => template === 'kitchen');
    if (!bedrooms || !kitchen) throw new Error('No areas');
    await renameArea(dutch, { areaId: kitchen.id, name: 'Kook', areaNames });
    await renameArea(dutch, { areaId: bedrooms.id, name: 'Keuken', areaNames });
    await renameArea(dutch, { areaId: kitchen.id, name: 'Kookhoek', areaNames });
    const [fridge] = await added(dutch, 'clean-fridge');
    const { tasks: copies } = await stored(dutch);
    expect(copies.find(({ id }) => id === fridge)?.areaId).toBe(kitchen.id);
  });

  it('adds the bins weekly, out the evening before until the collection, lapsing (ADR-0004 §4)', async () => {
    const head = await founded();
    const [bins] = await added(head, 'bin-general');
    if (!bins) throw new Error('No copy');
    expect(await shown(head, bins)).toMatchObject({
      frequency: 'weekly',
      start: Temporal.PlainDate.from('2026-10-08'),
      onMiss: 'lapse',
      window: {
        from: { dayOffset: -1, time: Temporal.PlainTime.from('18:00') },
        to: { dayOffset: 0, time: Temporal.PlainTime.from('07:00') },
      },
    });
  });

  it('spreads the first due dates of those nobody knows the last time of (ADR-0004 §8)', async () => {
    const head = await founded();
    const [oven, bedding, fridge] = await added(
      head,
      'clean-oven',
      'change-bedding',
      'clean-fridge',
    );
    const starts = await Promise.all(
      [bedding, fridge, oven].map(async (id) => (await shown(head, id ?? '')).start.toString()),
    );
    // Over 14, 31 and 92 days from today, shortest first.
    expect(starts).toEqual(['2026-10-08', '2026-10-18', '2026-12-08']);
  });

  it('is first due an interval after it was last done, even when that has passed (ADR-0004 §8)', async () => {
    const head = await founded();
    const result = await addTemplates(head, {
      templates: [
        { template: 'clean-oven', lastDone: '2026-09-01' },
        { template: 'clean-fridge', lastDone: '2025-10-08' },
      ],
      areaNames: head.areaNames,
    });
    if (!result.ok) throw new Error(`Not added: ${result.error}`);
    const [oven, fridge] = result.taskIds;
    expect((await shown(head, oven ?? '')).start.toString()).toBe('2026-12-01');
    // A year ago, monthly: overdue since 8 November 2025, as the clock never stopped.
    expect((await shown(head, fridge ?? '')).start.toString()).toBe('2025-11-08');
  });

  it('keeps a first due date that has passed when its copy is saved without changing it (ADR-0004 §3)', async () => {
    const head = await founded();
    const result = await addTemplates(head, {
      templates: [{ template: 'clean-fridge', lastDone: '2025-10-08' }],
      areaNames: head.areaNames,
    });
    if (!result.ok) throw new Error(`Not added: ${result.error}`);
    const [taskId = ''] = result.taskIds;
    const copy = await shown(head, taskId);
    const saved = await editTask(head, {
      duration: copy.duration,
      frequency: 'since-last-done',
      everyCount: 1,
      everyUnit: 'months',
      start: '2025-11-08',
      onMiss: 'roll over',
      areaId: copy.areaId,
      taskId,
      version: copy.version,
    });
    expect(saved).toEqual({ ok: true });
    expect((await shown(head, taskId)).start.toString()).toBe('2025-11-08');
  });

  const oven = [{ template: 'clean-oven' }];
  it.each([
    ['an unknown template', { templates: [{ template: 'polish-silver' }] }],
    ['the same template twice', { templates: [{ template: 'mop' }, { template: 'mop' }] }],
    ['a last time that is no day', { templates: [{ ...oven[0], lastDone: '2026-02-30' }] }],
    [
      'a last time for one on a frequency',
      { templates: [{ template: 'mop', lastDone: '2026-10-01' }] },
    ],
    ['no area names', { templates: oven, areaNames: undefined }],
    ['no area names in its language', { templates: oven, areaNames: { en: areaNames.en } }],
    [
      'no name for an area in its language',
      { templates: oven, areaNames: { ...areaNames, nl: { kitchen: 'Keuken' } } },
    ],
    [
      'no name for an area in another language',
      { templates: oven, areaNames: { ...areaNames, en: { kitchen: 'Kitchen' } } },
    ],
    [
      'an empty name for an area',
      { templates: oven, areaNames: { ...areaNames, nl: { ...areaNames.nl, kitchen: ' ' } } },
    ],
    [
      'a name for no catalogue area',
      { templates: oven, areaNames: { ...areaNames, nl: { ...areaNames.nl, attic: 'Zolder' } } },
    ],
  ])('refuses %s, and adds nothing', async (_case, input: object) => {
    const head = await founded('nl');
    const sent = { areaNames: head.areaNames, ...input };
    expect(await addTemplates(head, sent)).toEqual({ ok: false, error: 'invalid' });
    expect(await stored(head)).toEqual({ tasks: [], areas: [] });
  });

  it('says when no template was chosen', async () => {
    const head = await founded();
    expect(await addTemplates(head, { templates: [], areaNames })).toEqual({
      ok: false,
      error: 'none',
    });
  });

  it('says which were last done after today in the household’s time zone, and adds nothing', async () => {
    const head = await founded();
    // 00:30 on Friday 9 October in Brussels, still the 8th in UTC.
    head.clock.advance({ hours: 14, minutes: 30 });
    const result = await addTemplates(head, {
      templates: [
        { template: 'clean-oven', lastDone: '2026-10-10' },
        { template: 'clean-fridge', lastDone: '2026-10-09' },
        { template: 'dust', lastDone: '2026-10-11' },
      ],
      areaNames,
    });
    expect(result).toEqual({ ok: false, error: 'after-today', templates: ['clean-oven', 'dust'] });
    expect(await stored(head)).toEqual({ tasks: [], areas: [] });
  });

  it('adds a template once: says which the household has a copy of, even renamed, and adds nothing (ADR-0007 §2, clarification)', async () => {
    const head = await founded();
    const [oven] = await added(head, 'clean-oven', 'mop');
    const copy = await shown(head, oven ?? '');
    const renamed = await editTask(head, {
      taskId: oven,
      version: copy.version,
      name: 'Oven',
      duration: copy.duration,
      frequency: 'since-last-done',
      everyCount: 3,
      everyUnit: 'months',
      start: copy.start.toString(),
      onMiss: 'roll over',
      areaId: copy.areaId,
    });
    expect(renamed).toEqual({ ok: true });
    const result = await addTemplates(head, {
      templates: [{ template: 'dust' }, { template: 'mop' }, { template: 'clean-oven' }],
      areaNames,
    });
    expect(result).toEqual({ ok: false, error: 'added', templates: ['mop', 'clean-oven'] });
    expect((await stored(head)).tasks).toHaveLength(2);
  });

  it('counts the copies in its own household only (ADR-0007 §2, clarification)', async () => {
    const neighbour = await founded();
    await added(neighbour, 'clean-oven');
    const head = await founded();
    expect(
      await addTemplates(head, { templates: [{ template: 'clean-oven' }], areaNames }),
    ).toMatchObject({ ok: true });
  });

  it('adds a template again once its copy is removed (ADR-0001 §1, clarification)', async () => {
    const head = await founded();
    const [oven] = await added(head, 'clean-oven');
    await inHousehold(db, head.householdId, (tx) =>
      tx
        .update(tasks)
        .set({ removed: true })
        .where(eq(tasks.id, oven ?? '')),
    );
    expect(
      await addTemplates(head, { templates: [{ template: 'clean-oven' }], areaNames }),
    ).toMatchObject({
      ok: true,
    });
  });

  it('waits for a copy added at the same moment, and adds no second one (CODE-3, TEST-10)', async () => {
    const head = await founded();
    let adding: ReturnType<typeof addTemplates> | undefined;
    await inHousehold(db, head.householdId, async (tx) => {
      // As another add does: the household's lock, then the copy.
      await planningOf(tx, { lock: true });
      await tx.insert(tasks).values({
        householdId: head.householdId,
        name: null,
        template: 'clean-oven',
        duration: 45,
        everyCount: 3,
        everyUnit: 'months',
        start: '2026-10-08',
        timing: 'flexible',
        onMiss: 'roll over',
      });
      adding = addTemplates(head, { templates: [{ template: 'clean-oven' }], areaNames });
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
    });
    expect(await adding).toEqual({ ok: false, error: 'added', templates: ['clean-oven'] });
    expect((await stored(head)).tasks).toHaveLength(1);
  });

  it('is for heads with two factors only (ADR-0001 §2, ADR-0010 §3)', async () => {
    const head = await founded();
    const input = { templates: [{ template: 'mop' }], areaNames: head.areaNames };
    for (const member of [
      { ...head.member, twoFactor: false },
      { ...head.member, role: 'adult' as const },
      { ...head.member, role: 'child' as const },
      // A profile without an account never acts for itself (ADR-0018 §4).
      { ...head.member, hasAccount: false },
    ]) {
      expect(await addTemplates({ ...head, member }, input)).toEqual({
        ok: false,
        error: 'not-allowed',
      });
    }
    expect(await stored(head)).toEqual({ tasks: [], areas: [] });
  });
});
