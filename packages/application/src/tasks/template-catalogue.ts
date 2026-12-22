import { households, inHousehold } from '@householdr/db';
import {
  can,
  catalogueAreas,
  templateKeys,
  templates,
  type CatalogueArea,
  type Frequency,
  type Interval,
  type TemplateKey,
} from '@householdr/domain';
import * as v from 'valibot';
import type { HouseholdContext } from '../households/membership';
import { copiedTemplates, joinedArea } from './add-templates';
import { catalogueAreaNames, namesIn } from './areas';
import { sinceLastDone } from './task-fields';
import { areaNameOf, type AreaName } from './task-name';

/**
 * A template the household can add, with how long it takes and how often it is done to begin with:
 * a simple frequency, or about an interval after it was last done (ADR-0004 §3, §8; ADR-0007 §6).
 */
interface CatalogueTemplate {
  key: TemplateKey;
  /** In minutes. */
  duration: number;
  frequency: Frequency | typeof sinceLastDone;
  every?: Interval;
}

/** `key`'s template as the catalogue offers it. */
function catalogueTemplate(key: TemplateKey): CatalogueTemplate {
  const { duration, schedule } = templates[key];
  return schedule.kind === 'frequency'
    ? { key, duration, frequency: schedule.frequency }
    : { key, duration, frequency: sinceLastDone, every: schedule.every };
}

/**
 * A catalogue area's templates the household can add, in the catalogue's order, under the name of
 * the household's area their copies join: its own or renamed, or the catalogue area's, which
 * follows the reader while it isn't renamed or the household doesn't have it yet (ADR-0007 §6).
 */
export interface CatalogueGroup {
  area: CatalogueArea;
  name: AreaName;
  templates: CatalogueTemplate[];
}

type TemplateCatalogueResult =
  | {
      ok: true;
      /** The household's name. */
      household: string;
      /** Today in the household's time zone: no template was last done after it (ADR-0004 §8). */
      today: Temporal.PlainDate;
      /** The catalogue's areas with templates left to add, in its order. */
      areas: CatalogueGroup[];
    }
  /** Only heads change tasks, once signed in with two factors (ADR-0001 §2, ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' }
  /** The catalogue's area names don't name each area in the household's language. */
  | { ok: false; error: 'invalid' };

/**
 * What a head can add from the catalogue, by catalogue area (ADR-0007 §2 step 4, §6): every
 * template the household has no copy of, renamed or not, other than removed ones (§2,
 * clarification). The caller passes the catalogue's area names in every language, as for adding,
 * so each area is named as the one its copies would join (§6, clarification).
 */
export async function templateCatalogue(
  context: HouseholdContext,
  input: unknown,
): Promise<TemplateCatalogueResult> {
  if (!can(context.member, { action: 'household.tasks' })) {
    return { ok: false, error: 'not-allowed' };
  }
  const parsed = v.safeParse(v.looseObject({ areaNames: catalogueAreaNames }), input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  return inHousehold(
    context.db,
    context.householdId,
    async (tx): Promise<TemplateCatalogueResult> => {
      const [household] = await tx
        .select({
          name: households.name,
          timeZone: households.timeZone,
          language: households.language,
        })
        .from(households);
      if (!household) throw new Error('The household of a member is gone.');
      const areaNames = namesIn(parsed.output.areaNames, household.language);
      if (!areaNames) return { ok: false, error: 'invalid' };
      const copied = new Set(await copiedTemplates(tx));
      const groups: CatalogueGroup[] = [];
      for (const area of catalogueAreas) {
        const left = templateKeys.filter((key) => templates[key].area === area && !copied.has(key));
        if (left.length === 0) continue;
        const joined = await joinedArea(tx, area, areaNames[area]);
        groups.push({
          area,
          name: joined ? areaNameOf(joined) : { area },
          templates: left.map(catalogueTemplate),
        });
      }
      return {
        ok: true,
        household: household.name,
        today: context.clock.now().toZonedDateTimeISO(household.timeZone).toPlainDate(),
        areas: groups,
      };
    },
  );
}
