import { areas, households, inHousehold, schedules, tasks, type Transaction } from '@householdr/db';
import {
  can,
  firstDueDate,
  isTemplateKey,
  spreadFirstDueDates,
  templates,
  type CatalogueArea,
  type Interval,
  type TaskTemplate,
  type TemplateKey,
} from '@householdr/domain';
import { and, eq, isNotNull, or, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import type { HouseholdContext } from '../households/membership';
import { reachSetupStep } from '../households/setup-steps';
import { catalogueAreaNames, namesIn } from './areas';
import { storedSchedule } from './stored-schedule';
import { written } from './stored-task';
import { day, sinceLastDone, type TaskRepeatInput } from './task-fields';

type AddTemplatesResult =
  | {
      ok: true;
      taskIds: string[];
      /**
       * Whether setup's step 5 comes next: the household is in setup, and one of the copies usually
       * follows an outside calendar, whose days are still to set (ADR-0007 §2, §6).
       */
      calendarNext: boolean;
    }
  /** Only heads change tasks, once signed in with two factors (ADR-0001 §2, ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' }
  /**
   * Input no form sends: an unknown or repeated template, a malformed day, a last time for a
   * template that isn't counted from one, missing names.
   */
  | { ok: false; error: 'invalid' }
  /** No template was chosen. */
  | { ok: false; error: 'none' }
  /**
   * The household has a copy of these, renamed or not, so they aren't added again (ADR-0007 §2,
   * clarification).
   */
  | { ok: false; error: 'added'; templates: TemplateKey[] }
  /** These were last done after today, in the household's time zone (ADR-0004 §8). */
  | { ok: false; error: 'after-today'; templates: TemplateKey[] };

/**
 * What a head chose from the catalogue: templates, each once, and for one counted from when it was
 * last done, that day or `unknown` (ADR-0004 §8); and the catalogue's area names in every
 * language, by language, of which the household's own are matched by its language's (ADR-0007
 * §6, clarification). The messages hold those words, so the caller passes them in,
 * knowing nothing of the household (CODE-10, CODE-26).
 */
const chosen = v.looseObject({
  areaNames: catalogueAreaNames,
  templates: v.pipe(
    v.array(
      v.looseObject({
        template: v.custom<TemplateKey>(
          (value) => typeof value === 'string' && isTemplateKey(value),
        ),
        lastDone: v.optional(v.union([v.literal('unknown'), day]), 'unknown'),
      }),
    ),
    v.check((list) => new Set(list.map(({ template }) => template)).size === list.length),
  ),
});

/** What the head said about one template, once checked. */
interface Choice {
  template: TemplateKey;
  lastDone: Temporal.PlainDate | 'unknown';
}

/**
 * Adds copies of catalogue templates to the household, by a head (ADR-0007 §6), or none if it has
 * a copy of any of them already, renamed or not (§2, clarification): each named by its template
 * until renamed (ADR-0016 §6), with its seed duration, minimum age and seed burden as they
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
  const parsed = v.safeParse(chosen, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const choices: Choice[] = parsed.output.templates.map(({ template, lastDone }) => ({
    template,
    lastDone,
  }));
  if (choices.length === 0) return { ok: false, error: 'none' };
  // A last time only for a template counted from it.
  const valid = choices.every(
    ({ template, lastDone }) =>
      lastDone === 'unknown' || templates[template].schedule.kind === 'since-last-done',
  );
  if (!valid) return { ok: false, error: 'invalid' };
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<AddTemplatesResult> => {
    // Locked, as adding an area locks it, so that two adds at once don't both add a
    // catalogue area or a copy of one template, nor one add a "Keuken" another is adding (CODE-3;
    // ADR-0007 §2, §6, clarifications).
    const { actor } = await holdHousehold(tx, context);
    if (!can(actor, { action: 'household.tasks' })) return { ok: false, error: 'not-allowed' };
    const [household] = await tx
      .select({
        timeZone: households.timeZone,
        language: households.language,
        firstPlanWeek: households.firstPlanWeek,
      })
      .from(households);
    if (!household) throw new Error('The household of a member is gone.');
    // The names the household reads the catalogue's areas by, in its language now.
    const areaNames = namesIn(parsed.output.areaNames, household.language);
    if (!areaNames) return { ok: false, error: 'invalid' };
    const copied = new Set(await copiedTemplates(tx));
    const added = choices.filter(({ template }) => copied.has(template));
    if (added.length > 0) {
      return { ok: false, error: 'added', templates: added.map(({ template }) => template) };
    }
    const today = context.clock.now().toZonedDateTimeISO(household.timeZone).toPlainDate();
    const afterToday = choices.filter(
      ({ lastDone }) => lastDone !== 'unknown' && Temporal.PlainDate.compare(lastDone, today) > 0,
    );
    if (afterToday.length > 0) {
      return {
        ok: false,
        error: 'after-today',
        templates: afterToday.map(({ template }) => template),
      };
    }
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
    const inSetup = household.firstPlanWeek === null;
    const calendarNext =
      inSetup && choices.some(({ template }) => templates[template].outsideCalendar);
    // Choosing the tasks finishes step 4 (ADR-0007 §2, clarification).
    if (inSetup) await reachSetupStep(tx, householdId, 5);
    return { ok: true, taskIds, calendarNext };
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
 * The templates the household has a copy of, renamed or not, other than removed ones: a template
 * is added once (ADR-0007 §2, clarification; ADR-0001 §1, clarification).
 */
export async function copiedTemplates(tx: Transaction): Promise<TemplateKey[]> {
  const rows = await tx
    .selectDistinct({ template: tasks.template })
    .from(tasks)
    .where(and(isNotNull(tasks.template), eq(tasks.removed, false)));
  return rows.flatMap(({ template }) => (template ? [template] : []));
}

/**
 * The household's area a copy from catalogue area `area` joins, if it has one: the one it has for
 * that catalogue area, even renamed; else the one called `named`, the catalogue area's name in the
 * household's language, whoever gave it that name, compared whatever the case as area names are
 * (ADR-0001 §1, clarification; ADR-0007 §6, clarification).
 */
export async function joinedArea(tx: Transaction, area: CatalogueArea, named: string) {
  const [found] = await tx
    .select({ id: areas.id, name: areas.name, template: areas.template })
    .from(areas)
    .where(
      or(
        eq(areas.template, area),
        // An area that follows the reader has no name here, and matches by its template only.
        eq(sql`lower(${areas.name})`, named.toLowerCase()),
      ),
    )
    // Its own catalogue area first, should a head have named another area the same.
    .orderBy(sql`${areas.template} is distinct from ${area}`)
    .limit(1);
  return found;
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
    const found = await joinedArea(tx, area, named(area));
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
