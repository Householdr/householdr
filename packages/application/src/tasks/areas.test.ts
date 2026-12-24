import { areas, households, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planningOf } from '../plans/planning';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { areaNamesByLanguage as areaNames, catalogueArea, lockWaits } from '../testing';
import { addTask } from './add-task';
import { addArea, listAreas, removeArea, renameArea } from './areas';
import { editTask } from './edit-task';
import { listTasks } from './list-tasks';
import { taskToEdit } from './task-to-edit';

// A household's areas (ADR-0001 §1 with its clarification): added, renamed and removed by heads,
// seen by every member, and given to tasks, on a real database (TEST-11). Invented data (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

/** The id of area `name` of the household, as an adult sees it. */
const areaId = async (h: PlannedHousehold, name: string) => {
  const result = await listAreas(h.adult);
  const area = result.ok ? result.areas.find((a) => a.name === name) : undefined;
  if (!area) throw new Error(`No area ${name}`);
  return area.id;
};

/** A household that reads its catalogue areas in Dutch, as one can once Dutch is offered. */
const dutch = async () => {
  const h = await plannedHousehold(db);
  await h.inIt((tx) => tx.update(households).set({ language: 'nl' }));
  return h;
};

describe('areas (ADR-0001 §1, clarification)', () => {
  it('are added by heads and seen by every member, by name', async () => {
    const h = await plannedHousehold(db);
    expect(await addArea(h.head, { name: ' Kitchen ', areaNames })).toEqual({
      ok: true,
      name: 'Kitchen',
    });
    expect(await addArea(h.head, { name: 'Bathroom', areaNames })).toEqual({
      ok: true,
      name: 'Bathroom',
    });
    expect(await listAreas(h.adult)).toMatchObject({
      ok: true,
      household: 'Ash Lane',
      areas: [{ name: 'Bathroom' }, { name: 'Kitchen' }],
      mayChange: false,
    });
    expect(await listAreas(h.head)).toMatchObject({ mayChange: true });
    expect(await addArea(h.adult, { name: 'Garden', areaNames })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
  });

  it('are added one at a time, so a name added at the same moment is taken (CODE-3)', async () => {
    const h = await plannedHousehold(db);
    let adding: ReturnType<typeof addArea> | undefined;
    let added: { id: string } | undefined;
    await h.inIt(async (tx) => {
      // As adding a template's copy does: the household's lock, then the area.
      await planningOf(tx, { lock: true });
      [added] = await tx
        .insert(areas)
        .values({ householdId: h.householdId, name: 'Keuken' })
        .returning({ id: areas.id });
      adding = addArea(h.head, { name: 'keuken', areaNames });
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
    });
    expect(await adding).toEqual({ ok: false, error: 'taken', areaId: added?.id });
  });

  it('are renamed one at a time, so a name a template’s copy brings at the same moment is taken (CODE-3)', async () => {
    const h = await dutch();
    await addArea(h.head, { name: 'Zolder', areaNames });
    const attic = await areaId(h, 'Zolder');
    let renaming: ReturnType<typeof renameArea> | undefined;
    let kitchen: { id: string } | undefined;
    await h.inIt(async (tx) => {
      // As adding a template's copy does: the household's lock, then its catalogue area.
      await planningOf(tx, { lock: true });
      [kitchen] = await tx
        .insert(areas)
        .values({ householdId: h.householdId, name: null, template: 'kitchen' })
        .returning({ id: areas.id });
      renaming = renameArea(h.head, { areaId: attic, name: 'keuken', areaNames });
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
    });
    expect(await renaming).toEqual({ ok: false, error: 'taken', areaId: kitchen?.id });
  });

  it('keep apart from a catalogue area’s name as the household reads it, while that area follows the reader (ADR-0007 §6, clarification)', async () => {
    const h = await dutch();
    const kitchen = await catalogueArea(h.head, 'kitchen');
    const taken = { ok: false, error: 'taken', areaId: kitchen };
    expect(await addArea(h.head, { name: 'keuken', areaNames })).toEqual(taken);
    // Only the household's own areas count: a Dutch neighbour without the kitchen may use it.
    const neighbour = await dutch();
    expect(await addArea(neighbour.head, { name: 'Keuken', areaNames })).toEqual({
      ok: true,
      name: 'Keuken',
    });
    await addArea(h.head, { name: 'Zolder', areaNames });
    const attic = await areaId(h, 'Zolder');
    expect(await renameArea(h.head, { areaId: attic, name: 'KEUKEN', areaNames })).toEqual(taken);
    // In the household's language, not the head's: Dutch, whoever adds it.
    expect(await addArea(h.head, { name: 'Kitchen', areaNames })).toEqual({
      ok: true,
      name: 'Kitchen',
    });
    // Renamed, the kitchen leaves its catalogue name free.
    await renameArea(h.head, { areaId: kitchen, name: 'Kookhoek', areaNames });
    expect(await renameArea(h.head, { areaId: attic, name: 'Keuken', areaNames })).toEqual({
      ok: true,
      name: 'Keuken',
    });
  });

  it('rename a catalogue area to its own name as the household reads it', async () => {
    const h = await dutch();
    const kitchen = await catalogueArea(h.head, 'kitchen');
    expect(await renameArea(h.head, { areaId: kitchen, name: 'keuken', areaNames })).toEqual({
      ok: true,
      name: 'keuken',
    });
  });

  it('refuse catalogue area names that leave out the household’s language or an area', async () => {
    const h = await dutch();
    await addArea(h.head, { name: 'Zolder', areaNames });
    const attic = await areaId(h, 'Zolder');
    const invalid = { ok: false, error: 'invalid' };
    for (const names of [
      undefined,
      { en: areaNames.en },
      { ...areaNames, nl: { kitchen: 'Keuken' } },
      { ...areaNames, nl: { ...areaNames.nl, kitchen: ' ' } },
      { ...areaNames, nl: { ...areaNames.nl, kitchen: 'x'.repeat(51) } },
    ]) {
      expect(await addArea(h.head, { name: 'Kelder', areaNames: names })).toEqual(invalid);
      expect(await renameArea(h.head, { areaId: attic, name: 'Kelder', areaNames: names })).toEqual(
        invalid,
      );
    }
  });

  it('refuse a name that is empty, too long, or another area’s whatever the case', async () => {
    const h = await plannedHousehold(db);
    await addArea(h.head, { name: 'Kitchen', areaNames });
    const kitchen = await areaId(h, 'Kitchen');
    expect(await addArea(h.head, { name: '  ', areaNames })).toEqual({
      ok: false,
      error: 'invalid',
    });
    expect(await addArea(h.head, { name: 'x'.repeat(51), areaNames })).toEqual({
      ok: false,
      error: 'invalid',
    });
    expect(await addArea(h.head, { name: 'KITCHEN', areaNames })).toEqual({
      ok: false,
      error: 'taken',
      areaId: kitchen,
    });
    await addArea(h.head, { name: 'Garden', areaNames });
    const garden = await areaId(h, 'Garden');
    expect(await renameArea(h.head, { areaId: garden, name: 'kitchen', areaNames })).toEqual({
      ok: false,
      error: 'taken',
      areaId: kitchen,
    });
    // Its own name, in another case, is fine.
    expect(await renameArea(h.head, { areaId: garden, name: 'GARDEN', areaNames })).toEqual({
      ok: true,
      name: 'GARDEN',
    });
  });

  it('group the tasks given one, and leave them without one once removed', async () => {
    const h = await plannedHousehold(db);
    await addArea(h.head, { name: 'Kitchen', areaNames });
    const kitchen = await areaId(h, 'Kitchen');
    const dishes = {
      name: 'Do the dishes',
      duration: 20,
      frequency: 'daily',
      start: '2026-10-12',
      onMiss: 'roll over',
    };
    const added = await addTask(h.head, { ...dishes, areaId: kitchen });
    if (!added.ok) throw new Error('Not added');
    expect(await listTasks(h.adult)).toMatchObject({
      areas: [{ id: kitchen, name: 'Kitchen' }],
      tasks: [{ name: 'Do the dishes', areaId: kitchen }],
    });
    expect(await taskToEdit(h.head, { taskId: added.taskId })).toMatchObject({
      task: { areaId: kitchen },
      areas: [{ id: kitchen, name: 'Kitchen' }],
    });
    expect(await removeArea(h.head, { areaId: kitchen })).toEqual({ ok: true, name: 'Kitchen' });
    const result = await taskToEdit(h.head, { taskId: added.taskId });
    expect(result.ok && result.task.areaId).toBeUndefined();
    expect(await removeArea(h.head, { areaId: kitchen })).toEqual({
      ok: false,
      error: 'not-found',
    });
  });

  it('are changed on a task, and refused if not the household’s', async () => {
    const h = await plannedHousehold(db);
    const other = await plannedHousehold(db);
    await addArea(other.head, { name: 'Garden', areaNames });
    const theirs = await areaId(other, 'Garden');
    const taskId = await h.task('Mow the lawn', 40, 'weekly', '2026-10-12');
    const mow = {
      taskId,
      version: 1,
      name: 'Mow the lawn',
      duration: 40,
      frequency: 'weekly',
      start: '2026-10-12',
      onMiss: 'roll over',
    };
    expect(await editTask(h.head, { ...mow, areaId: theirs })).toEqual({
      ok: false,
      error: 'invalid',
      fields: ['area'],
    });
    await addArea(h.head, { name: 'Garden', areaNames });
    const garden = await areaId(h, 'Garden');
    expect(await editTask(h.head, { ...mow, areaId: garden })).toEqual({ ok: true });
    expect(await taskToEdit(h.head, { taskId })).toMatchObject({
      task: { areaId: garden, version: 2 },
    });
  });

  it('keep a catalogue area following the reader when saved without a name, and rename it with one (ADR-0007 §6)', async () => {
    const h = await plannedHousehold(db);
    const kitchen = await catalogueArea(h.head, 'kitchen');
    expect(await renameArea(h.head, { areaId: kitchen, areaNames })).toEqual({
      ok: true,
      area: 'kitchen',
    });
    expect(await listAreas(h.adult)).toMatchObject({ areas: [{ id: kitchen, area: 'kitchen' }] });
    expect(await renameArea(h.head, { areaId: kitchen, name: 'Kookhoek', areaNames })).toEqual({
      ok: true,
      name: 'Kookhoek',
    });
    expect(await listAreas(h.adult)).toMatchObject({ areas: [{ id: kitchen, name: 'Kookhoek' }] });
    const pets = await catalogueArea(h.head, 'pets');
    expect(await removeArea(h.head, { areaId: pets })).toEqual({ ok: true, area: 'pets' });
  });

  it('are renamed and removed by heads only, and only the household’s own (ADR-0001 §2, ADR-0017 §10)', async () => {
    const h = await plannedHousehold(db);
    const kitchen = await catalogueArea(h.head, 'kitchen');
    const neighbours = await plannedHousehold(db);
    const theirs = await catalogueArea(neighbours.head, 'kitchen');
    for (const input of [
      { areaId: kitchen, areaNames },
      { areaId: kitchen, name: 'Kookhoek', areaNames },
    ]) {
      expect(await renameArea(h.adult, input)).toEqual({ ok: false, error: 'not-allowed' });
    }
    for (const input of [
      { areaId: theirs, areaNames },
      { areaId: theirs, name: 'Kookhoek', areaNames },
    ]) {
      expect(await renameArea(h.head, input)).toEqual({ ok: false, error: 'not-found' });
    }
    expect(await removeArea(h.adult, { areaId: kitchen })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    expect(await removeArea(h.head, { areaId: theirs })).toEqual({ ok: false, error: 'not-found' });
    expect(await listAreas(h.adult)).toMatchObject({ areas: [{ id: kitchen, area: 'kitchen' }] });
    expect(await listAreas(neighbours.adult)).toMatchObject({
      areas: [{ id: theirs, area: 'kitchen' }],
    });
  });
});
