import { households, tasks, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { catalogueAreas, templateKeys } from '@householdr/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plannedHousehold } from '../plans/testing';
import { areaNamesByLanguage as areaNames } from '../testing';
import { addTemplates } from './add-templates';
import { addArea, renameArea } from './areas';
import { templateCatalogue } from './template-catalogue';

// What a head can add from the catalogue (ADR-0007 §2 step 4, §6, and its 2026-12-22
// clarification), on a real database (TEST-11). Invented data (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

type Household = Awaited<ReturnType<typeof plannedHousehold>>;

/** Adds copies of `templates`, as step 4 does, and gives their ids. */
const added = async (h: Household, ...templates: string[]) => {
  const result = await addTemplates(h.head, {
    templates: templates.map((template) => ({ template })),
    areaNames,
  });
  if (!result.ok) throw new Error(`Not added: ${result.error}`);
  return result.taskIds;
};

/** The catalogue as `h`'s head sees it. */
const catalogue = async (h: Household) => {
  const result = await templateCatalogue(h.head, { areaNames });
  if (!result.ok) throw new Error(`No catalogue: ${result.error}`);
  return result;
};

/** The group of catalogue area `area`, if it has templates left. */
const group = async (h: Household, area: string) =>
  (await catalogue(h)).areas.find((g) => g.area === area);

/** The templates `area` offers, by key. */
const offered = async (h: Household, area: string) =>
  (await group(h, area))?.templates.map(({ key }) => key);

describe('templateCatalogue (ADR-0007 §2 step 4, §6)', () => {
  it('offers every template to a new household, by area, in the catalogue’s order', async () => {
    const h = await plannedHousehold(db);
    const result = await catalogue(h);
    expect(result).toMatchObject({ ok: true, household: 'Ash Lane' });
    expect(result.today.toString()).toBe('2026-10-08');
    expect(result.areas.map(({ area }) => area)).toEqual([...catalogueAreas]);
    const listed = result.areas.flatMap(({ templates }) => templates);
    expect(listed.map(({ key }) => key)).toEqual([...templateKeys]);
    expect(result.areas[0]).toMatchObject({ area: 'kitchen', name: { area: 'kitchen' } });
    // How long and how often to begin with, a frequency or an interval since last done.
    expect(listed.find(({ key }) => key === 'cook-dinner')).toEqual({
      key: 'cook-dinner',
      duration: 45,
      frequency: 'daily',
    });
    expect(listed.find(({ key }) => key === 'clean-oven')).toEqual({
      key: 'clean-oven',
      duration: 45,
      frequency: 'since-last-done',
      every: { count: 3, unit: 'months' },
    });
  });

  it('leaves out a template the household has a copy of, even renamed, until it is removed (clarification)', async () => {
    const h = await plannedHousehold(db);
    const [oven] = await added(h, 'clean-oven');
    expect(await offered(h, 'kitchen')).not.toContain('clean-oven');
    await h.inIt((tx) =>
      tx
        .update(tasks)
        .set({ name: 'Oven' })
        .where(eq(tasks.id, oven ?? '')),
    );
    expect(await offered(h, 'kitchen')).not.toContain('clean-oven');
    await h.inIt((tx) =>
      tx
        .update(tasks)
        .set({ removed: true })
        .where(eq(tasks.id, oven ?? '')),
    );
    expect(await offered(h, 'kitchen')).toContain('clean-oven');
  });

  it('reads the household’s own copies and areas only (TEST-4)', async () => {
    const neighbour = await plannedHousehold(db);
    await neighbour.inIt((tx) => tx.update(households).set({ language: 'nl' }));
    await added(neighbour, 'clean-oven');
    await addArea(neighbour.head, { name: 'badkamer', areaNames });
    const h = await plannedHousehold(db);
    await h.inIt((tx) => tx.update(households).set({ language: 'nl' }));
    expect(await offered(h, 'kitchen')).toContain('clean-oven');
    expect((await group(h, 'bathroom'))?.name).toEqual({ area: 'bathroom' });
  });

  it('leaves out an area once every template of it is added', async () => {
    const h = await plannedHousehold(db);
    await added(h, 'feed-pets', 'walk-dog', 'clean-litter');
    expect(await group(h, 'pets')).toBeUndefined();
  });

  it('names each area as the one its copies join: the household’s, renamed or its own, else the catalogue’s (ADR-0007 §6, clarification)', async () => {
    const h = await plannedHousehold(db);
    await h.inIt((tx) => tx.update(households).set({ language: 'nl' }));
    await added(h, 'clean-oven');
    expect((await group(h, 'kitchen'))?.name).toEqual({ area: 'kitchen' });
    const listed = await h.inIt((tx) => tx.select({ id: tasks.areaId }).from(tasks));
    await renameArea(h.head, { areaId: listed[0]?.id ?? '', name: 'Kookhoek', areaNames });
    expect((await group(h, 'kitchen'))?.name).toEqual({ name: 'Kookhoek' });
    // The household's own "badkamer", which a bathroom copy would join (ADR-0007 §6).
    await addArea(h.head, { name: 'badkamer', areaNames });
    expect((await group(h, 'bathroom'))?.name).toEqual({ name: 'badkamer' });
    expect((await group(h, 'laundry'))?.name).toEqual({ area: 'laundry' });
  });

  it('gives today in the household’s time zone', async () => {
    const h = await plannedHousehold(db);
    // 00:30 on Friday 9 October in Brussels, still the 8th in UTC.
    h.clock.advance({ hours: 14, minutes: 30 });
    expect((await catalogue(h)).today.toString()).toBe('2026-10-09');
  });

  it('is for heads with two factors only, and wants the area names in the household’s language', async () => {
    const h = await plannedHousehold(db);
    expect(await templateCatalogue(h.adult, { areaNames })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    for (const member of [
      { ...h.head.member, twoFactor: false },
      { ...h.head.member, role: 'child' as const },
      // A profile without an account never acts for itself (ADR-0018 §4).
      { ...h.head.member, hasAccount: false },
    ]) {
      expect(await templateCatalogue({ ...h.head, member }, { areaNames })).toEqual({
        ok: false,
        error: 'not-allowed',
      });
    }
    for (const names of [undefined, { nl: areaNames.nl }]) {
      expect(await templateCatalogue(h.head, { areaNames: names })).toEqual({
        ok: false,
        error: 'invalid',
      });
    }
  });
});
