import { households, inHousehold, members, type Transaction } from '@householdr/db';
import {
  appliesToHome,
  can,
  catalogueAreas,
  homeFeatures,
  templateKeys,
  templates,
  type CatalogueArea,
  type Frequency,
  type HomeFeature,
  type Interval,
  type TemplateKey,
} from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import { isCurrentMember } from '../households/former-members';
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
  /**
   * Whether it is listed: in setup's step 4 every template is, and when adding tasks later every
   * one until the head answers what the home has, then those that apply to it (ADR-0007 §2).
   */
  listed: boolean;
  /** Whether it starts ticked: in setup's step 4, if it applies to the home (ADR-0007 §2). */
  preselected: boolean;
}

/**
 * `key`'s template as the catalogue offers it to `home`. Setup's step 4 (`choosing`) lists every
 * template; later, only those that apply to the home, or every one while it isn't `answered`.
 */
function catalogueTemplate(
  key: TemplateKey,
  home: readonly HomeFeature[],
  { choosing, answered }: { choosing: boolean; answered: boolean },
): CatalogueTemplate {
  const applies = appliesToHome(templates[key], home);
  const offer = { listed: choosing || !answered || applies, preselected: choosing && applies };
  const { duration, schedule } = templates[key];
  return schedule.kind === 'frequency'
    ? { key, duration, frequency: schedule.frequency, ...offer }
    : { key, duration, frequency: sinceLastDone, every: schedule.every, ...offer };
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
      /**
       * Whether this is setup's step 4, whose templates start ticked: the household is in setup and
       * hasn't added any yet. Afterwards, adding tasks only filters them (ADR-0007 §2).
       */
      choosing: boolean;
      /**
       * What the home has, as answered; until then children in setup's step 4 if the household has a
       * child, and nothing otherwise (ADR-0007 §2).
       */
      home: HomeFeature[];
      /** The catalogue's areas with templates left to add, in its order. */
      areas: CatalogueGroup[];
    }
  /** Only heads change tasks, once signed in with two factors (ADR-0001 §2, ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' }
  /** The catalogue's area names don't name each area in the household's language. */
  | { ok: false; error: 'invalid' }
  /** An answer about the home is to something setup doesn't ask. */
  | { ok: false; error: 'unknown-answer' };

/** What the home has, if the head answered (ADR-0007 §2 step 3). */
const answers = v.looseObject({ home: v.optional(v.array(v.picklist(homeFeatures))) });

/** What the home has if step 3 is skipped: children if one is a member, nothing else (§2). */
async function assumedHome(tx: Transaction): Promise<HomeFeature[]> {
  const [child] = await tx
    .select({ id: members.id })
    .from(members)
    .where(and(eq(members.role, 'child'), isCurrentMember))
    .limit(1);
  return child ? ['children'] : [];
}

/**
 * What a head can add from the catalogue, by catalogue area (ADR-0007 §2 step 4, §6): every
 * template the household has no copy of, renamed or not, other than removed ones (§2,
 * clarification). The caller passes the catalogue's area names in every language, as for adding,
 * so each area is named as the one its copies would join (§6, clarification); and, once the head
 * answered, what the home has, which preselects the templates in setup's step 4 and filters them
 * later. The answers aren't stored (§2).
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
  const asked = v.safeParse(answers, input);
  if (!asked.success) return { ok: false, error: 'unknown-answer' };
  return inHousehold(
    context.db,
    context.householdId,
    async (tx): Promise<TemplateCatalogueResult> => {
      const [household] = await tx
        .select({
          name: households.name,
          timeZone: households.timeZone,
          language: households.language,
          firstPlanWeek: households.firstPlanWeek,
        })
        .from(households);
      if (!household) throw new Error('The household of a member is gone.');
      const areaNames = namesIn(parsed.output.areaNames, household.language);
      if (!areaNames) return { ok: false, error: 'invalid' };
      const copied = new Set(await copiedTemplates(tx));
      const choosing = household.firstPlanWeek === null && copied.size === 0;
      const answered = asked.output.home !== undefined;
      const home = asked.output.home ?? (choosing ? await assumedHome(tx) : []);
      const groups: CatalogueGroup[] = [];
      for (const area of catalogueAreas) {
        const left = templateKeys.filter((key) => templates[key].area === area && !copied.has(key));
        if (left.length === 0) continue;
        const joined = await joinedArea(tx, area, areaNames[area]);
        groups.push({
          area,
          name: joined ? areaNameOf(joined) : { area },
          templates: left.map((key) => catalogueTemplate(key, home, { choosing, answered })),
        });
      }
      return {
        ok: true,
        household: household.name,
        today: context.clock.now().toZonedDateTimeISO(household.timeZone).toPlainDate(),
        choosing,
        home,
        areas: groups,
      };
    },
  );
}
