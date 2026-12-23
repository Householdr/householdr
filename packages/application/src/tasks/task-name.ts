import type { CatalogueArea, TemplateKey } from '@householdr/domain';

/**
 * A task's name as use cases return it: its own, as typed, or its template's, which follows the
 * reader's language until a head renames the task (ADR-0016 §6). The page says it in words, since
 * use cases hold no translated text (CODE-26).
 */
export type TaskName = { name: string; template?: never } | { template: TemplateKey; name?: never };

/** An area's name: its own, or its catalogue area's, which follows the reader until renamed. */
export type AreaName = { name: string; area?: never } | { area: CatalogueArea; name?: never };

/** A task as a choice, such as whose dates to share, by its name. */
export type NamedTask = { id: string } & TaskName;

/** A task's name from its row: its own if it has one, else its template's. */
export function taskNameOf(row: { name: string | null; template: TemplateKey | null }): TaskName {
  if (row.name !== null) return { name: row.name };
  if (row.template !== null) return { template: row.template };
  throw new Error('A task has neither a name nor a template.');
}

/** Just the name of something named, such as a task as a choice, without the rest. */
export function justTheName(named: TaskName): TaskName {
  return named.name === undefined ? { template: named.template } : { name: named.name };
}

/** An area's name from its row: its own if it has one, else its catalogue area's (ADR-0007 §6). */
export function areaNameOf(row: { name: string | null; template: CatalogueArea | null }): AreaName {
  if (row.name !== null) return { name: row.name };
  if (row.template !== null) return { area: row.template };
  throw new Error('An area has neither a name nor a catalogue area.');
}

/** What `byName` orders by: a task's or an area's name. */
type Named = { id: string; name?: string; template?: string; area?: string };

/**
 * A stable order for names the use case can't say: own names first, by name, then templates by
 * slug, then by id. The page sorts again by the words it shows.
 */
export function byName(a: Named, b: Named): number {
  const own = (named: Named) => (named.name === undefined ? 1 : 0);
  const key = (named: Named) => named.name ?? named.template ?? named.area ?? '';
  return own(a) - own(b) || key(a).localeCompare(key(b)) || a.id.localeCompare(b.id);
}

/**
 * The activity log's columns that name a task as it is now: its own name, or its template, which
 * the log then says in the reader's language (ADR-0016 §6).
 */
export function loggedTaskName(
  name: TaskName,
): { taskName: string; taskTemplate: null } | { taskName: null; taskTemplate: TemplateKey } {
  return name.name === undefined
    ? { taskName: null, taskTemplate: name.template }
    : { taskName: name.name, taskTemplate: null };
}

/** A logged task's name, from its entry's columns, or null for an entry about no task. */
export function taskNameLogged(row: {
  taskName: string | null;
  taskTemplate: TemplateKey | null;
}): TaskName | null {
  if (row.taskName === null && row.taskTemplate === null) return null;
  return taskNameOf({ name: row.taskName, template: row.taskTemplate });
}
