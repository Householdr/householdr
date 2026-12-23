import {
  areas,
  inHousehold,
  parentalConsents,
  tasks,
  type Database,
  type Transaction,
} from '@householdr/db';
import type { CatalogueArea, TemplateKey } from '@householdr/domain';
import { eq, sql } from 'drizzle-orm';
import { defaultFlags } from './flags/values';
import type { FlagKey } from './flags/registry';
import type {
  Clock,
  Flags,
  LogFields,
  Logger,
  Mail,
  Mailer,
  Push,
  PushContent,
  PushOutcome,
  PushTarget,
} from './ports';

/** A mailer that keeps what it is asked to send, for use-case tests (TEST-11). */
export function recordingMailer(): Mailer & { sent: Mail[] } {
  const sent: Mail[] = [];
  return {
    sent,
    send: (mail) => {
      sent.push(mail);
      return Promise.resolve();
    },
  };
}

/**
 * A push port that keeps what it is asked to send, and answers each with `outcome`, the endpoint's
 * own if given: for tests of delivery (TEST-11).
 */
export function recordingPush(
  outcome: PushOutcome | ((endpoint: string) => PushOutcome) = 'sent',
): Push & { sent: { to: PushTarget; content: PushContent }[] } {
  const sent: { to: PushTarget; content: PushContent }[] = [];
  return {
    sent,
    send: (to, content) => {
      sent.push({ to, content });
      return Promise.resolve(typeof outcome === 'function' ? outcome(to.endpoint) : outcome);
    },
  };
}

/** One line a recording logger kept. */
export interface LogLine {
  level: 'info' | 'warn' | 'error';
  event: string;
  fields: LogFields;
}

/** A logger that keeps its lines, for tests of what is logged (TEST-11). */
export function recordingLogger(): Logger & { lines: LogLine[] } {
  const lines: LogLine[] = [];
  const at =
    (level: LogLine['level']) =>
    (event: string, fields: LogFields = {}) => {
      lines.push({ level, event, fields });
    };
  return { lines, info: at('info'), warn: at('warn'), error: at('error') };
}

/** A clock that stands still until a test moves it on (TEST-11). */
export function settableClock(start: Temporal.Instant): Clock & {
  advance: (by: Temporal.DurationLike) => void;
} {
  let now = start;
  return {
    now: () => now,
    advance: (by) => {
      now = now.add(by);
    },
  };
}

/** Flags at their registry defaults, except those a test sets (TEST-9). */
export function settableFlags(values: Partial<Record<FlagKey, boolean>> = {}): Flags {
  return { isOn: (flag) => values[flag] ?? defaultFlags.isOn(flag) };
}

/**
 * The parental consents kept in household `householdId`, as stored (ADR-0010 §9): for tests of
 * what a page has kept, which can't read the database themselves (CODE-4).
 */
export function keptConsents(db: Database, householdId: string) {
  return inHousehold(db, householdId, (tx) =>
    tx
      .select({
        givenAt: parentalConsents.givenAt,
        text: parentalConsents.text,
        language: parentalConsents.language,
      })
      .from(parentalConsents),
  );
}

/** Who a household's rows are written for in a test: its database and the household. */
interface InHousehold {
  db: Database;
  householdId: string;
}

/**
 * Makes task `taskId` a copy of `template` that follows its template's name, as adding it from the
 * catalogue does (ADR-0007 §6, ADR-0016 §6).
 */
export async function followTemplate(
  context: InHousehold,
  taskId: string,
  template: TemplateKey,
): Promise<void> {
  await inHousehold(context.db, context.householdId, (tx) =>
    tx.update(tasks).set({ name: null, template }).where(eq(tasks.id, taskId)),
  );
}

/**
 * The catalogue's area names in every language, as a page passes them in: the household's language
 * picks the names it reads its areas by (ADR-0007 §6, clarification). Invented for tests, apart
 * from the messages.
 */
export const areaNamesByLanguage: Record<'en' | 'nl', Record<CatalogueArea, string>> = {
  en: {
    kitchen: 'Kitchen',
    bathroom: 'Bathroom',
    'living-spaces': 'Living spaces',
    bedrooms: 'Bedrooms',
    laundry: 'Laundry',
    waste: 'Waste',
    outdoor: 'Outdoor',
    pets: 'Pets',
    admin: 'Admin',
  },
  nl: {
    kitchen: 'Keuken',
    bathroom: 'Badkamer',
    'living-spaces': 'Leefruimtes',
    bedrooms: 'Slaapkamers',
    laundry: 'Was en strijk',
    waste: 'Afval',
    outdoor: 'Buiten',
    pets: 'Huisdieren',
    admin: 'Administratie',
  },
};

/** Adds the catalogue's area `area` to the household, following the reader, and gives its id. */
export async function catalogueArea(context: InHousehold, area: CatalogueArea): Promise<string> {
  const [row] = await inHousehold(context.db, context.householdId, (tx) =>
    tx
      .insert(areas)
      .values({ householdId: context.householdId, name: null, template: area })
      .returning({ id: areas.id }),
  );
  if (!row) throw new Error('No area');
  return row.id;
}

/**
 * Waits until another connection waits on a lock `tx` holds, so that a test knows the call it
 * started is held up by that lock rather than merely slower (TEST-2); fails after `ms` if none
 * does.
 */
export async function untilWaitedOn(tx: Transaction, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    const { rows } = await tx.execute<{ waited: boolean }>(sql`
      select exists (
        select from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))
      ) as waited`);
    if (rows[0]?.waited) return;
    if (Date.now() > deadline) {
      throw new Error(`Nothing waited on this transaction's locks within ${String(ms)} ms.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * How many connections to this database wait for another one's lock now: for tests that hold a row
 * until those they started wait for it, so that what overlaps is set, never left to chance (TEST-10).
 */
export async function lockWaits(db: Database): Promise<number> {
  const { rows } = await db.execute(
    sql`select pid from pg_stat_activity
    where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`,
  );
  return rows.length;
}
