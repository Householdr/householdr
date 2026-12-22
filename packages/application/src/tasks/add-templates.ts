import { areas, households, inHousehold, schedules, tasks, type Transaction } from '@householdr/db';
import {
  can,
  catalogueAreas,
  firstDueDate,
  isTemplateKey,
  spreadFirstDueDates,
  templates,
  type CatalogueArea,
  type Interval,
  type TaskTemplate,
  type TemplateKey,
} from '@householdr/domain';
import { eq, or, sql } from 'drizzle-orm';
import * as v from 'valibot';
import type { HouseholdContext } from '../households/membership';
import { areaName } from './areas';
import { storedSchedule } from './stored-schedule';
import { written } from './stored-task';
import { day, sinceLastDone, type TaskRepeatInput } from './task-fields';

type AddTemplatesResult =
  | { ok: true; taskIds: string[] }
  /** Only heads change tasks, once signed in with two factors (ADR-0001 §2, ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' }
  | { ok: false; error: 'invalid' };

/** A name for each of the catalogue's areas, in one language. */
const namesInOneLanguage = v.pipe(
  v.record(v.picklist(catalogueAreas), areaName),
  v.check((names) => catalogueAreas.every((area) => names[area] !== undefined)),
  // Checked to name every area.
  v.transform((names) => names as Record<CatalogueArea, string>),
);

/**
 * What a head chose from the catalogue: at least one template, each once, and for one counted from
 * when it was last done, that day or `unknown` (ADR-0004 §8); and the catalogue's area names in
 * every language, by language, of which the household's own are matched by its language's
 * (ADR-0007 §6, clarification). The messages hold those words, so the caller passes them in,
 * knowing nothing of the household (CODE-10, CODE-26).
 */
const chosen = v.looseObject({
  areaNames: v.record(v.string(), namesInOneLanguage),
  templates: v.pipe(
    v.array(
      v.looseObject({
        template: v.custom<TemplateKey>(
          (value) => typeof value === 'string' && isTemplateKey(value),
        ),
        lastDone: v.optional(v.union([v.literal('unknown'), day]), 'unknown'),
      }),
    ),
    v.minLength(1),
    v.check((list) => new Set(list.map(({ template }) => template)).size === list.length),
  ),
});

/** What the head said about one template, once checked. */
interface Choice {
  template: TemplateKey;
  lastDone: Temporal.PlainDate | 'unknown';
}

/**
 * Adds copies of catalogue templates to the household, by a head (ADR-0007 §6): each named by its
 * template until renamed (ADR-0016 §6), with its seed duration, minimum age and seed burden as they
 * are now (§4, ADR-0003 §2), and its default schedule from today. One counted from when it was last
 * done is first due an interval after that day, even when that has passed, and those nobody knows
 * the last time of are spread across their intervals (ADR-0004 §8). Each copy goes into its
 * catalogue area, which becomes one of the household's: the one it already has for that area, else
 * the one whose name is the one the household reads that area by, whatever the case and whoever
 * gave it, else a new one (§6, clarification).
 */
export async function addTemplates(
  context: HouseholdContext,
  input: unknown,
): Promise<AddTemplatesResult> {
  if (!can(context.member, { action: 'household.tasks' })) {
    return { ok: false, error: 'not-allowed' };
  }
  const parsed = v.safeParse(chosen, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const choices: Choice[] = parsed.output.templates.map(({ template, lastDone }) => ({
    template,
    lastDone,
  }));
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<AddTemplatesResult> => {
    // Locked, as adding an area locks it, so that two adds at once don't both add a catalogue
    // area, nor one add a "Keuken" another is adding (CODE-3; ADR-0007 §6, clarification).
    const [household] = await tx
      .select({ timeZone: households.timeZone, language: households.language })
      .from(households)
      .for('update');
    if (!household) throw new Error('The household of a member is gone.');
    // The names the household reads the catalogue's areas by, in its language now.
    const areaNames = parsed.output.areaNames[household.language];
    if (!areaNames) return { ok: false, error: 'invalid' };
    const today = context.clock.now().toZonedDateTimeISO(household.timeZone).toPlainDate();
    // A last time only for a template counted from it, and never after today.
    const valid = choices.every(
      ({ template, lastDone }) =>
        lastDone === 'unknown' ||
        (templates[template].schedule.kind === 'since-last-done' &&
          Temporal.PlainDate.compare(lastDone, today) <= 0),
    );
    if (!valid) return { ok: false, error: 'invalid' };
    const starts = firstDueDates(choices, today);
    const areaIds = await householdAreas(
      tx,
      householdId,
      choices.map(({ template }) => templates[template].area),
      (area) => areaNames[area],
    );
    const taskIds: string[] = [];
    for (const { template } of choices) {
      const seed: TaskTemplate = templates[template];
      const { schedule: dates, columns } = written(repeatOf(seed, starts.get(template) ?? today));
      let scheduleId: string | null = null;
      if (dates) {
        const [schedule] = await tx
          .insert(schedules)
          .values({ householdId, ...storedSchedule(dates) })
          .returning({ id: schedules.id });
        if (!schedule) throw new Error('No schedule was written.');
        scheduleId = schedule.id;
      }
      const [task] = await tx
        .insert(tasks)
        .values({
          householdId,
          name: null,
          template,
          duration: seed.duration,
          minimumAge: seed.minimumAge,
          // Its seed as it is now, which a later catalogue change leaves alone (ADR-0007 §6).
          prior: seed.burden,
          areaId: areaIds.get(seed.area) ?? null,
          scheduleId,
          ...columns,
        })
        .returning({ id: tasks.id });
      if (!task) throw new Error('No task was written.');
      taskIds.push(task.id);
    }
    return { ok: true, taskIds };
  });
}

/**
 * The first due dates of the templates counted from when they were last done: an interval after
 * that day, or spread across their intervals from today when nobody knows (ADR-0004 §8,
 * ADR-0007 §6). A day that has passed stays: the chore is overdue, as it stays due until it is
 * done (ADR-0004 §8), and the days before today don't pause its clock (ADR-0007 §3,
 * clarification). So a copy is the one new task whose start can lie before today: `isStartDay`
 * bounds a first time a head picks, and this one comes from when the chore was last done.
 */
function firstDueDates(
  choices: readonly Choice[],
  today: Temporal.PlainDate,
): Map<TemplateKey, Temporal.PlainDate> {
  const starts = new Map<TemplateKey, Temporal.PlainDate>();
  const unknown: { id: TemplateKey; every: Interval }[] = [];
  for (const { template, lastDone } of choices) {
    const { schedule } = templates[template];
    if (schedule.kind !== 'since-last-done') continue;
    if (lastDone === 'unknown') unknown.push({ id: template, every: schedule.every });
    else starts.set(template, firstDueDate(schedule.every, lastDone));
  }
  const spread = spreadFirstDueDates(unknown, today);
  for (const { id } of unknown) {
    const start = spread.get(id);
    if (start) starts.set(id, start);
  }
  return starts;
}

/** A template's default schedule as a task's input, starting on `start` (ADR-0004 §3, §4, §8). */
function repeatOf({ schedule }: TaskTemplate, start: Temporal.PlainDate): TaskRepeatInput {
  if (schedule.kind === 'since-last-done') {
    return {
      frequency: sinceLastDone,
      start,
      everyCount: schedule.every.count,
      everyUnit: schedule.every.unit,
    };
  }
  const { timing } = schedule;
  return {
    frequency: schedule.frequency,
    start,
    onMiss: schedule.onMiss,
    ownDates: false,
    ...(timing.kind === 'fixed' && { window: { from: timing.from, to: timing.to } }),
  };
}

/**
 * The household's area for each of `wanted`, adding those it doesn't have: the one it has for that
 * catalogue area, even renamed; else the one whose name is `named` for that area, whoever gave it
 * that name, compared whatever the case as area names are (ADR-0001 §1, clarification); else a new
 * one that follows the reader (ADR-0007 §6, clarification).
 */
async function householdAreas(
  tx: Transaction,
  householdId: string,
  wanted: readonly CatalogueArea[],
  named: (area: CatalogueArea) => string,
): Promise<Map<CatalogueArea, string>> {
  const ids = new Map<CatalogueArea, string>();
  for (const area of new Set(wanted)) {
    const [found] = await tx
      .select({ id: areas.id })
      .from(areas)
      .where(
        or(
          eq(areas.template, area),
          // An area that follows the reader has no name here, and matches by its template only.
          eq(sql`lower(${areas.name})`, named(area).toLowerCase()),
        ),
      )
      // Its own catalogue area first, should a head have named another area the same.
      .orderBy(sql`${areas.template} is distinct from ${area}`);
    if (found) {
      ids.set(area, found.id);
      continue;
    }
    const [added] = await tx
      .insert(areas)
      .values({ householdId, name: null, template: area })
      .returning({ id: areas.id });
    if (!added) throw new Error('No area was written.');
    ids.set(area, added.id);
  }
  return ids;
}
