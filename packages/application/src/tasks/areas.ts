import { areas, households, inHousehold, tasks, type Transaction } from '@householdr/db';
import { can, catalogueAreas, type CatalogueArea } from '@householdr/domain';
import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import type { HouseholdContext } from '../households/membership';
import { areaNameOf, byName, type AreaName } from './task-name';

/**
 * An area of the household, as its pages show it (ADR-0001 §1): by its own name, or by its
 * catalogue area's, which follows the reader until renamed (ADR-0007 §6).
 */
export type Area = { id: string } & AreaName;

/** An area's name: plain text of 1 to 50 characters (ADR-0001 §1, clarification). */
const areaName = v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(50));

/** A name for each of the catalogue's areas, in one language. */
const namesInOneLanguage = v.pipe(
  v.record(v.picklist(catalogueAreas), areaName),
  v.check((names) => catalogueAreas.every((area) => names[area] !== undefined)),
  // Checked to name every area.
  v.transform((names) => names as Record<CatalogueArea, string>),
);

/**
 * The catalogue's area names in every maintained language, by language: the messages hold those
 * words, so the caller passes them in, knowing nothing of the household (CODE-10, CODE-26). The
 * household's own language picks the names it reads its catalogue areas by (ADR-0007 §6,
 * clarification).
 */
export const catalogueAreaNames = v.record(v.string(), namesInOneLanguage);

/** The names in `language`, the household's, if `names` has them. */
export function namesIn(
  names: v.InferOutput<typeof catalogueAreaNames>,
  language: string,
): Record<CatalogueArea, string> | undefined {
  return Object.hasOwn(names, language) ? names[language] : undefined;
}

/** Which area a change is for: an id the household's areas could have, or none of them. */
const areaReference = v.looseObject({ areaId: v.pipe(v.string(), v.uuid()) });

/** The household's areas, by name. */
export async function areasOf(tx: Transaction): Promise<Area[]> {
  const rows = await tx
    .select({ id: areas.id, name: areas.name, template: areas.template })
    .from(areas);
  return rows.map((row): Area => ({ id: row.id, ...areaNameOf(row) })).toSorted(byName);
}

/**
 * The household's area called `name`, whatever the case, other than `except`, if it has one: by its
 * own name, or by its catalogue area's name in `catalogue`, the household's language, while it
 * follows the reader (ADR-0001 §1, clarification; ADR-0007 §6, clarification).
 */
export async function areaNamed(
  tx: Transaction,
  name: string,
  catalogue: Record<CatalogueArea, string>,
  except?: string,
): Promise<string | undefined> {
  const lower = name.toLowerCase();
  const found = await tx
    .select({ id: areas.id, name: areas.name, template: areas.template })
    .from(areas)
    .where(
      and(
        or(eq(sql`lower(${areas.name})`, lower), isNull(areas.name)),
        except === undefined ? undefined : ne(areas.id, except),
      ),
    );
  const named = found.find(
    (area) =>
      // An area with a name of its own is here only because that name matched.
      area.name !== null ||
      (area.template !== null && catalogue[area.template].toLowerCase() === lower),
  );
  return named?.id;
}

/**
 * The catalogue's area names in the household's language, if `names` has them. Its caller holds the
 * household, as adding a template's copy does, so that a name is still free when it is given (CODE-3;
 * ADR-0007 §6, clarification).
 */
async function catalogueNames(tx: Transaction, names: v.InferOutput<typeof catalogueAreaNames>) {
  const [household] = await tx.select({ language: households.language }).from(households);
  if (!household) throw new Error('The household of a member is gone.');
  return namesIn(names, household.language);
}

type ListAreasResult =
  | {
      ok: true;
      /** The household's name. */
      household: string;
      areas: Area[];
      /** Whether the member may add, rename and remove areas: a head with two factors. */
      mayChange: boolean;
    }
  | { ok: false; error: 'not-allowed' };

/** The household's areas, which every member sees (ADR-0001 §1, clarification). */
export async function listAreas(context: HouseholdContext): Promise<ListAreasResult> {
  if (!can(context.member, { action: 'household.view' })) {
    return { ok: false, error: 'not-allowed' };
  }
  return inHousehold(context.db, context.householdId, async (tx) => {
    const [household] = await tx.select({ name: households.name }).from(households);
    if (!household) throw new Error('The household of a member is gone.');
    return {
      ok: true as const,
      household: household.name,
      areas: await areasOf(tx),
      mayChange: can(context.member, { action: 'household.tasks' }),
    };
  });
}

type ChangeAreaResult =
  | ({ ok: true } & AreaName)
  /** Only heads change areas, once signed in with two factors (ADR-0001 §2, ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' }
  /** The household has no such area, or no longer. */
  | { ok: false; error: 'not-found' }
  /**
   * The name is empty or longer than 50 characters, or the catalogue's area names don't name each
   * area in the household's language.
   */
  | { ok: false; error: 'invalid' }
  /**
   * Another of the household's areas, `areaId`, has that name, whatever the case, or reads so to
   * the household as a catalogue area.
   */
  | { ok: false; error: 'taken'; areaId: string };

/**
 * Adds an area with the name given, by a head (ADR-0001 §1, clarification), unless another area has
 * it or reads so to the household (ADR-0007 §6, clarification).
 */
export async function addArea(
  context: HouseholdContext,
  input: unknown,
): Promise<ChangeAreaResult> {
  const parsed = v.safeParse(
    v.looseObject({ name: areaName, areaNames: catalogueAreaNames }),
    input,
  );
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { name, areaNames } = parsed.output;
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<ChangeAreaResult> => {
    const { actor } = await holdHousehold(tx, context);
    if (!can(actor, { action: 'household.tasks' })) return { ok: false, error: 'not-allowed' };
    const catalogue = await catalogueNames(tx, areaNames);
    if (!catalogue) return { ok: false, error: 'invalid' };
    const taken = await areaNamed(tx, name, catalogue);
    if (taken) return { ok: false, error: 'taken', areaId: taken };
    await tx.insert(areas).values({ householdId, name });
    return { ok: true, name };
  });
}

/**
 * Renames one of the household's areas, by a head (ADR-0001 §1, clarification), unless another area
 * has the name or reads so to the household (ADR-0007 §6, clarification). Without a name, it keeps
 * the one it has, so a catalogue area keeps following the reader (§6).
 */
export async function renameArea(
  context: HouseholdContext,
  input: unknown,
): Promise<ChangeAreaResult> {
  const target = v.safeParse(areaReference, input);
  if (!target.success) return { ok: false, error: 'not-found' };
  const parsed = v.safeParse(
    v.looseObject({ name: v.optional(areaName), areaNames: catalogueAreaNames }),
    input,
  );
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { areaId } = target.output;
  const { name, areaNames } = parsed.output;
  return inHousehold(context.db, context.householdId, async (tx): Promise<ChangeAreaResult> => {
    const { actor } = await holdHousehold(tx, context);
    if (!can(actor, { action: 'household.tasks' })) return { ok: false, error: 'not-allowed' };
    if (name === undefined) {
      const [kept] = await tx
        .select({ name: areas.name, template: areas.template })
        .from(areas)
        .where(eq(areas.id, areaId));
      return kept ? { ok: true, ...areaNameOf(kept) } : { ok: false, error: 'not-found' };
    }
    const catalogue = await catalogueNames(tx, areaNames);
    if (!catalogue) return { ok: false, error: 'invalid' };
    const taken = await areaNamed(tx, name, catalogue, areaId);
    if (taken) return { ok: false, error: 'taken', areaId: taken };
    const [renamed] = await tx
      .update(areas)
      .set({ name })
      .where(eq(areas.id, areaId))
      .returning({ id: areas.id });
    return renamed ? { ok: true, name } : { ok: false, error: 'not-found' };
  });
}

type RemoveAreaResult =
  | ({ ok: true } & AreaName)
  | { ok: false; error: 'not-allowed' }
  | { ok: false; error: 'not-found' };

/**
 * Removes one of the household's areas, by a head; its tasks are left without one (ADR-0001 §1,
 * clarification).
 */
export async function removeArea(
  context: HouseholdContext,
  input: unknown,
): Promise<RemoveAreaResult> {
  const target = v.safeParse(areaReference, input);
  if (!target.success) return { ok: false, error: 'not-found' };
  const { areaId } = target.output;
  return inHousehold(context.db, context.householdId, async (tx): Promise<RemoveAreaResult> => {
    // Locked, as changing a task locks it: this changes several tasks at once, as new dates for the
    // tasks on a schedule do, and the two could wait for each other's in a circle.
    const { actor } = await holdHousehold(tx, context);
    if (!can(actor, { action: 'household.tasks' })) return { ok: false, error: 'not-allowed' };
    await tx.update(tasks).set({ areaId: null }).where(eq(tasks.areaId, areaId));
    const [removed] = await tx
      .delete(areas)
      .where(eq(areas.id, areaId))
      .returning({ name: areas.name, template: areas.template });
    return removed ? { ok: true, ...areaNameOf(removed) } : { ok: false, error: 'not-found' };
  });
}
