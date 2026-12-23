import { comparisons, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { catalogueAreas, templates } from '@householdr/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { draftPlan } from '../plans/draft-plan';
import { plannedHousehold } from '../plans/testing';
import { addTemplates } from '../tasks/add-templates';
import { editTask } from '../tasks/edit-task';
import { taskToEdit } from '../tasks/task-to-edit';
import { householdBurdens } from './household-burdens';

// Learned burdens reaching the plan (ADR-0003 §1–§4, ADR-0001 §5), on a real database (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

describe('householdBurdens (ADR-0003 §1–§4)', () => {
  it('charges each member by their own answers, and others at the prior', async () => {
    const h = await plannedHousehold(db);
    const vacuum = await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    const bathroom = await h.task('Bathroom', 30, 'weekly', '2026-10-16');
    // Alex finds the bathroom harder than vacuuming, every time they are asked.
    await h.inIt((tx) =>
      tx.insert(comparisons).values(
        Array.from({ length: 5 }, () => ({
          householdId: h.householdId,
          memberId: h.alex,
          harderTaskId: bathroom,
          easierTaskId: vacuum,
          answeredAt: new Date('2026-10-08T08:00:00Z'),
        })),
      ),
    );
    const burdenOf = await h.inIt((tx) =>
      householdBurdens(tx, Temporal.PlainDate.from('2026-10-08')),
    );
    expect(burdenOf(bathroom, h.alex)).toBeGreaterThan(1);
    expect(burdenOf(vacuum, h.alex)).toBeLessThan(1);
    expect(burdenOf(bathroom, h.robin)).toBe(1);

    // The draft charges each assignment at its member's own burden (ADR-0001 §5).
    await draftPlan(h.scheduler, { week: '2026-10-12' });
    const rows = (await h.plan('2026-10-12'))?.rows ?? [];
    for (const row of rows) {
      const task = row.task === 'Vacuum' ? vacuum : bathroom;
      const member = row.member === 'Alex' ? h.alex : h.robin;
      expect(row.cost).toBeCloseTo(30 * burdenOf(task, member));
    }
  });

  it('starts a template’s copy at its seed burden when it was added, for a member without answers too (ADR-0003 §2, ADR-0007 §6)', async () => {
    const h = await plannedHousehold(db);
    const custom = await h.task('Shelves', 30, 'weekly', '2026-10-14');
    const areaNames = { en: Object.fromEntries(catalogueAreas.map((area) => [area, area])) };
    const added = await addTemplates(h.head, {
      templates: [{ template: 'clean-oven' }],
      areaNames,
    });
    if (!added.ok) throw new Error(`Not added: ${added.error}`);
    const [oven = ''] = added.taskIds;
    // Rescaling divides both by the same, so only the priors tell them apart: 1.5 for cleaning the
    // oven, 1.0 for a task of the household's own.
    const ratio = async () => {
      const burdenOf = await h.inIt((tx) =>
        householdBurdens(tx, Temporal.PlainDate.from('2026-10-08')),
      );
      return burdenOf(oven, h.robin) / burdenOf(custom, h.robin);
    };
    expect(await ratio()).toBeCloseTo(1.5, 5);
    // A seed the catalogue changes later changes no copy added before (ADR-0007 §6).
    const template = templates['clean-oven'] as { burden: number };
    const seed = template.burden;
    template.burden = 0.4;
    try {
      expect(await ratio()).toBeCloseTo(1.5, 5);
    } finally {
      template.burden = seed;
    }
  });

  it('starts everyone at the household’s own baseline, and leaves members’ answers alone (ADR-0003 §3c)', async () => {
    const h = await plannedHousehold(db);
    const vacuum = await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    const bathroom = await h.task('Bathroom', 30, 'weekly', '2026-10-16');
    const ratios = async () => {
      const burdenOf = await h.inIt((tx) =>
        householdBurdens(tx, Temporal.PlainDate.from('2026-10-08')),
      );
      const ratio = (member: string) => burdenOf(bathroom, member) / burdenOf(vacuum, member);
      return { alex: ratio(h.alex), robin: ratio(h.robin) };
    };
    const editor = async () => {
      const result = await taskToEdit(h.head, { taskId: bathroom });
      if (!result.ok) throw new Error(`Not found: ${result.error}`);
      return JSON.stringify(result);
    };
    const unanswered = await editor();
    // Alex finds vacuuming harder.
    await h.inIt((tx) =>
      tx.insert(comparisons).values({
        householdId: h.householdId,
        memberId: h.alex,
        harderTaskId: vacuum,
        easierTaskId: bathroom,
        answeredAt: new Date('2026-10-08T08:00:00Z'),
      }),
    );
    // The page a head sets it on is the same, whether anyone answered or not (§5).
    expect(await editor()).toBe(unanswered);

    const before = await ratios();
    expect(before.robin).toBe(1);
    expect(before.alex).toBeLessThan(1);
    const saved = await editTask(h.head, {
      ...{ taskId: bathroom, version: 1, name: 'Bathroom', duration: 30, frequency: 'weekly' },
      ...{ start: '2026-10-16', onMiss: 'roll over', burden: 2 },
    });
    expect(saved).toEqual({ ok: true });
    const after = await ratios();
    // Robin, who never answered, gets the baseline; Alex starts from it and stays below.
    expect(after.robin).toBeCloseTo(2, 5);
    expect(after.alex).toBeGreaterThan(before.alex);
    expect(after.alex).toBeLessThan(after.robin);
    expect(await h.inIt((tx) => tx.$count(comparisons))).toBe(1);
  });
});
