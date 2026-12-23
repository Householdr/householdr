import { inHousehold, parentalConsents, type Database } from '@householdr/db';
import { sql } from 'drizzle-orm';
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
