import { areas, households, inHousehold, schedules, tasks, type Transaction } from '@householdr/db';
import {
  can,
  defaultOnMiss,
  householdDate,
  isTaskDuration,
  readTaskList,
  repeatFrom,
  spreadFirstDueDates,
  taskList,
  type CatalogueArea,
  type Interval,
  type ListedRepeat,
  type ListedTask,
  type TaskList,
} from '@householdr/domain';
import { and, eq, inArray, isNull, notExists } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import type { HouseholdContext } from '../households/membership';
import { areaNamed, catalogueAreaNames, namesIn } from './areas';
import { textOf } from './file-text';
import { removeClaimed } from './removal';
import { storedSchedule } from './stored-schedule';
import { written } from './stored-task';
import { sinceLastDone, type TaskRepeatInput } from './task-fields';

/** The names of the catalogue's tasks in every maintained language, which copies show (ADR-0016 §6). */
const templateNames = v.record(v.string(), v.record(v.string(), v.string()));
type TemplateNames = v.InferOutput<typeof templateNames>;

/** Why a listed task starts unticked: the household has one by that name, or an earlier line does. */
type Known = 'household' | 'list';

type ReadListResult =
  | {
      ok: true;
      household: string;
      tasks: (ListedTask & { known?: Known })[];
      leftOut: Extract<TaskList, { ok: true }>['leftOut'];
    }
  | Extract<TaskList, { ok: false }>
  | { ok: false; error: 'not-allowed' };

/** Names are the same whatever the case, as for areas (ADR-0051 §3). */
const same = (name: string) => name.toLowerCase();

/**
 * The names of the household's repeating tasks, compared by `same`: one that follows a template goes by
 * its name in each language, as members can read it in any of them (ADR-0016 §6).
 */
async function takenNames(tx: Transaction, names: TemplateNames): Promise<Set<string>> {
  const rows = await tx
    .select({ name: tasks.name, template: tasks.template })
    .from(tasks)
    .where(and(isNull(tasks.once), eq(tasks.removed, false)));
  return new Set(
    rows.flatMap(({ name, template }) => {
      if (name !== null) return [same(name)];
      if (template === null) return [];
      return Object.values(names).flatMap((each) => {
        const translated = each[template];
        return translated === undefined ? [] : [same(translated)];
      });
    }),
  );
}

/** The text of the file `bytes`, for a head to bring in as a list, unless it is too large. */
export function taskListText(bytes: Uint8Array): string | undefined {
  return bytes.length > taskList.bytes ? undefined : textOf(bytes);
}

/**
 * The tasks of a list a head pasted, for them to check: nothing is added, kept or logged (ADR-0051 §1,
 * §6). One the household has by that name, or that an earlier line has, says so (§3).
 */
export async function readList(
  context: HouseholdContext,
  input: { list: string; templateNames: TemplateNames },
): Promise<ReadListResult> {
  if (!can(context.member, { action: 'household.tasks' })) {
    return { ok: false, error: 'not-allowed' };
  }
  const read = readTaskList(input.list);
  if (!read.ok) return read;
  return inHousehold(context.db, context.householdId, async (tx): Promise<ReadListResult> => {
    const [household] = await tx.select({ name: households.name }).from(households);
    if (!household) throw new Error('The household of a member is gone.');
    const taken = await takenNames(tx, input.templateNames);
    const earlier = new Set<string>();
    const listed = read.tasks.map((task) => {
      const name = same(task.name);
      const known: Known | undefined = taken.has(name)
        ? 'household'
        : earlier.has(name)
          ? 'list'
          : undefined;
      earlier.add(name);
      return { ...task, ...(known && !task.problem && { known }) };
    });
    return { ok: true, household: household.name, tasks: listed, leftOut: read.leftOut };
  });
}

/** A field of a listed task that has to be filled in. */
export type ListedField = 'repeat' | 'minutes';

type AddListResult =
  | {
      ok: true;
      /** What was added, for `undoList` to take back. */
      taskIds: string[];
      areaIds: string[];
    }
  /** Only heads change tasks, once signed in with two factors (ADR-0001 §2, ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' }
  /** Input no form sends: another list, a line it doesn't have or that can't be added. */
  | { ok: false; error: 'invalid' }
  /** No task was chosen. */
  | { ok: false; error: 'none' }
  /** The lines whose how often or minutes aren't filled in as they can be. */
  | { ok: false; error: 'fields'; lines: { line: number; fields: ListedField[] }[] }
  /** The household got tasks by the names of these lines since the head saw the list (§3). */
  | { ok: false; error: 'known'; lines: number[] };

/**
 * What a head chose of a list: the list itself, which is read again, so that names and areas are only
 * ever what it says; the lines to add, by their place in it, each with how often and the minutes; and
 * the lines the page said the household has already.
 */
const chosen = v.looseObject({
  list: v.string(),
  lines: v.pipe(
    v.array(v.object({ line: v.number(), repeat: v.string(), minutes: v.number() })),
    v.maxLength(taskList.tasks),
    v.check((lines) => new Set(lines.map(({ line }) => line)).size === lines.length),
  ),
  seen: v.pipe(v.array(v.number()), v.maxLength(taskList.tasks)),
  areaNames: catalogueAreaNames,
  templateNames,
});

/** A task to add. */
interface Chosen {
  /** Its place in the list, as an id to spread first due dates by. */
  id: string;
  line: number;
  name: string;
  area: string | undefined;
  repeat: ListedRepeat;
  minutes: number;
}

/**
 * Adds the tasks a head chose of a list, all or none (ADR-0051 §1, §4): the household's own, as `addTask`
 * adds one with its form as it starts, from today. Those counted from when they were last done are
 * spread across their intervals, as nobody said when that was (ADR-0004 §8). Each goes into the
 * household's area by the name the list gives, whatever the case, or a new one.
 */
export async function addList(context: HouseholdContext, input: unknown): Promise<AddListResult> {
  const parsed = v.safeParse(chosen, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { list, lines, seen, areaNames, templateNames: names } = parsed.output;
  const read = readTaskList(list);
  if (!read.ok) return { ok: false, error: 'invalid' };
  if (lines.length === 0) return { ok: false, error: 'none' };
  const adding: Chosen[] = [];
  const refused: { line: number; fields: ListedField[] }[] = [];
  for (const { line, repeat: sent, minutes } of lines) {
    const task = read.tasks[line];
    if (!task || task.problem) return { ok: false, error: 'invalid' };
    const repeat = repeatFrom(sent);
    const fields: ListedField[] = [];
    if (!repeat) fields.push('repeat');
    if (!isTaskDuration(minutes)) fields.push('minutes');
    if (repeat && fields.length === 0) {
      adding.push({ id: String(line), line, name: task.name, area: task.area, repeat, minutes });
    } else refused.push({ line, fields });
  }
  if (refused.length > 0) return { ok: false, error: 'fields', lines: refused };
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<AddListResult> => {
    // Locked, as adding an area or a task locks it, so that of two lists sent at once the second sees
    // what the first added (CODE-3).
    const { planning, actor } = await holdHousehold(tx, context);
    if (!can(actor, { action: 'household.tasks' })) return { ok: false, error: 'not-allowed' };
    const { calendar } = planning;
    const [household] = await tx.select({ language: households.language }).from(households);
    const catalogue = household && namesIn(areaNames, household.language);
    if (!catalogue) return { ok: false, error: 'invalid' };
    const taken = await takenNames(tx, names);
    const known = adding.filter(({ line, name }) => taken.has(same(name)) && !seen.includes(line));
    if (known.length > 0)
      return { ok: false, error: 'known', lines: known.map(({ line }) => line) };
    const today = householdDate(context.clock.now(), calendar.timeZone);
    const counted = adding.flatMap(({ id, repeat }) =>
      typeof repeat === 'string' ? [] : [{ id, every: repeat }],
    );
    const starts = spreadFirstDueDates(counted, today);
    const { ids, added } = await listedAreas(tx, householdId, adding, catalogue);
    const taskIds: string[] = [];
    for (const { id, name, area, repeat, minutes } of adding) {
      const { schedule: dates, columns } = written(repeatInput(repeat, starts.get(id) ?? today));
      let scheduleId: string | null = null;
      if (dates) {
        const [schedule] = await tx
          .insert(schedules)
          .values({ householdId, ...storedSchedule(dates) })
          .returning({ id: schedules.id });
        if (!schedule) throw new Error('No schedule was written.');
        scheduleId = schedule.id;
      }
      const areaId = area === undefined ? null : (ids.get(same(area)) ?? null);
      const [task] = await tx
        .insert(tasks)
        .values({ householdId, name, duration: minutes, areaId, scheduleId, ...columns })
        .returning({ id: tasks.id });
      if (!task) throw new Error('No task was written.');
      taskIds.push(task.id);
    }
    return { ok: true, taskIds, areaIds: added };
  });
}

/** How often a listed task is done, as a form that was left as it starts sends it. */
function repeatInput(repeat: Interval | ListedRepeat, start: Temporal.PlainDate): TaskRepeatInput {
  if (typeof repeat !== 'string') {
    return {
      frequency: sinceLastDone,
      start,
      everyCount: repeat.count,
      everyUnit: repeat.unit,
    };
  }
  return { frequency: repeat, start, onMiss: defaultOnMiss, ownDates: false };
}

/**
 * The household's areas by the names `listed` tasks give, as `same` compares them, and the ids of those
 * `added` as it had none by that name, also not from the catalogue (ADR-0007 §6, clarification).
 */
async function listedAreas(
  tx: Transaction,
  householdId: string,
  listed: readonly Chosen[],
  catalogue: Record<CatalogueArea, string>,
) {
  const ids = new Map<string, string>();
  const added: string[] = [];
  for (const { area } of listed) {
    if (area === undefined || ids.has(same(area))) continue;
    const found = await areaNamed(tx, area, catalogue);
    if (found !== undefined) {
      ids.set(same(area), found);
      continue;
    }
    const [row] = await tx
      .insert(areas)
      .values({ householdId, name: area })
      .returning({ id: areas.id });
    if (!row) throw new Error('No area was written.');
    ids.set(same(area), row.id);
    added.push(row.id);
  }
  return { ids, added };
}

const reference = v.pipe(v.string(), v.uuid());
const listAdded = v.looseObject({
  taskIds: v.pipe(v.array(reference), v.nonEmpty(), v.maxLength(taskList.tasks)),
  areaIds: v.pipe(v.array(reference), v.maxLength(taskList.tasks)),
});

type UndoListResult =
  | {
      ok: true;
      removed: number;
      /** How many stay, as someone changed them since. */
      kept: number;
    }
  | { ok: false; error: 'not-allowed' }
  /** Input no form sends. */
  | { ok: false; error: 'invalid' };

/**
 * Takes back the tasks and areas that `addList` gave the ids of, by a head, as `removeTask` removes one
 * (ADR-0051 §5): the tasks nobody changed since, and of the areas those that have no task now. One already
 * removed is left at that. It doesn't check that they came from a list: a head may remove each anyway.
 */
export async function undoList(context: HouseholdContext, input: unknown): Promise<UndoListResult> {
  const parsed = v.safeParse(listAdded, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { taskIds, areaIds } = parsed.output;
  return inHousehold(context.db, context.householdId, async (tx): Promise<UndoListResult> => {
    // Locked, as drafting locks it, so no draft being made meanwhile plans them again.
    const { planning, actor } = await holdHousehold(tx, context);
    if (!can(actor, { action: 'household.tasks' })) return { ok: false, error: 'not-allowed' };
    const { calendar } = planning;
    const today = householdDate(context.clock.now(), calendar.timeZone);
    const found = await tx
      .select({ id: tasks.id, scheduleId: tasks.scheduleId, version: tasks.version })
      .from(tasks)
      .where(and(inArray(tasks.id, taskIds), eq(tasks.removed, false)))
      .for('update');
    const unchanged = found.filter(({ version }) => version === 1);
    for (const { id, scheduleId } of unchanged) {
      await removeClaimed(tx, id, scheduleId, today, context.member.id);
    }
    if (areaIds.length > 0) {
      await tx
        .delete(areas)
        .where(
          and(
            inArray(areas.id, areaIds),
            notExists(tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.areaId, areas.id))),
          ),
        );
    }
    return { ok: true, removed: unchanged.length, kept: found.length - unchanged.length };
  });
}
