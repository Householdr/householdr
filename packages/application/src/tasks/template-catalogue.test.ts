import { households, members, tasks, type Database } from '@householdr/db';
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
      listed: true,
      preselected: false,
    });
    expect(listed.find(({ key }) => key === 'clean-oven')).toEqual({
      key: 'clean-oven',
      duration: 45,
      frequency: 'since-last-done',
      every: { count: 3, unit: 'months' },
      listed: true,
      preselected: false,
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

describe('the questions about the home (ADR-0007 §2 step 3)', () => {
  /** The catalogue for `home` as answered, or before the head answers. */
  const answered = async (h: Household, home?: string[]) => {
    const result = await templateCatalogue(h.head, { areaNames, home });
    if (!result.ok) throw new Error(`No catalogue: ${result.error}`);
    const offers = result.areas.flatMap(({ templates }) => templates);
    return {
      choosing: result.choosing,
      home: result.home,
      listed: offers.filter(({ listed }) => listed).map(({ key }) => key),
      preselected: offers.filter(({ preselected }) => preselected).map(({ key }) => key),
    };
  };

  it('preselect in setup what applies to the home, with every template listed', async () => {
    const h = await plannedHousehold(db, { started: null });
    const before = await answered(h);
    // Skipped: no to everything, as nobody is a child.
    expect(before).toMatchObject({ choosing: true, home: [], listed: [...templateKeys] });
    expect(before.preselected).toEqual(expect.arrayContaining(['cook-dinner', 'wash-up']));
    expect(before.preselected).not.toContain('mow-lawn');
    const after = await answered(h, ['garden', 'dishwasher']);
    expect(after).toMatchObject({ home: ['garden', 'dishwasher'], listed: [...templateKeys] });
    expect(after.preselected).toEqual(expect.arrayContaining(['mow-lawn', 'load-dishwasher']));
    expect(after.preselected).not.toContain('wash-up');
    // Not stored: asked again, they start over.
    expect(await answered(h)).toEqual(before);
  });

  it('start on children while the household has a child, until answered', async () => {
    const h = await plannedHousehold(db, { started: null });
    const [child] = await h.inIt((tx) =>
      tx
        .insert(members)
        .values({
          householdId: h.householdId,
          name: 'Kim',
          role: 'child',
          birthDate: '2019-05-01',
        })
        .returning({ id: members.id }),
    );
    const assumed = await answered(h);
    expect(assumed.home).toEqual(['children']);
    expect(assumed.preselected).toContain('tidy-toys');
    const denied = await answered(h, []);
    expect(denied.home).toEqual([]);
    expect(denied.preselected).not.toContain('tidy-toys');
    // Another household's children say nothing about this one (TEST-4).
    expect((await answered(await plannedHousehold(db))).home).toEqual([]);
    // Nor does a former member.
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ leftAt: new Date('2026-10-05T00:00:00Z') })
        .where(eq(members.id, child?.id ?? '')),
    );
    expect((await answered(h)).home).toEqual([]);
  });

  it('only filter when adding tasks later: once some were added, or the household started', async () => {
    const h = await plannedHousehold(db, { started: null });
    await added(h, 'cook-dinner');
    for (const household of [h, await plannedHousehold(db)]) {
      const later = await answered(household, ['pets']);
      expect(later).toMatchObject({ choosing: false, preselected: [] });
      expect(later.listed).toEqual(expect.arrayContaining(['feed-pets', 'wash-up', 'mop']));
      expect(later.listed).not.toContain('mow-lawn');
      expect(later.listed).not.toContain('load-dishwasher');
    }
  });

  it('list everything when adding later until they are answered, assuming nothing', async () => {
    const h = await plannedHousehold(db);
    await h.inIt((tx) =>
      tx.insert(members).values({
        householdId: h.householdId,
        name: 'Kim',
        role: 'child',
        birthDate: '2019-05-01',
      }),
    );
    const before = { choosing: false, home: [], preselected: [] };
    expect(await answered(h)).toEqual({ ...before, listed: [...templateKeys] });
    // Answered with none of them, only what applies to every such home is left.
    const none = await answered(h, []);
    expect(none).toMatchObject(before);
    expect(none.listed).toContain('wash-up');
    expect(none.listed).not.toContain('tidy-toys');
    // Once all of that is added, nothing suits the answers, though the rest is there unanswered.
    await added(h, ...none.listed);
    expect((await answered(h, [])).listed).toEqual([]);
    expect((await answered(h)).listed).toEqual(
      templateKeys.filter((key) => !none.listed.includes(key)),
    );
  });

  it('are the five setup asks, and no others', async () => {
    const h = await plannedHousehold(db);
    for (const home of [['pool'], 'garden', [null]]) {
      expect(await templateCatalogue(h.head, { areaNames, home })).toEqual({
        ok: false,
        error: 'unknown-answer',
      });
    }
  });
});
