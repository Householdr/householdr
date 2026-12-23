import { sql } from 'drizzle-orm';
import type { Transaction } from './connection';

/** The PostgreSQL channel every change that open pages follow is announced on (ADR-0019 §2). */
export const changesChannel = 'household_changes';

/**
 * What changed in a household, for its open pages to load again (ADR-0019 §1, clarification): a
 * task done or undone, the published plan, a draft, which only heads hear of, or the household's
 * settings.
 */
export type ChangeType = 'completion' | 'plan' | 'draft' | 'household';

/**
 * Announces a change to the open pages of the household transaction `tx` is in, on every web
 * instance, once it commits and only then (ADR-0019 §2, CODE-15). It names the household, what kind
 * of thing changed, and `by`, the member whose action it was, if any, so that nothing is announced
 * to them as someone else's; that never goes to a browser. Nothing else goes in: the pages load
 * again through the guard.
 */
export async function announceChange(tx: Transaction, type: ChangeType, by?: string) {
  await tx.execute(sql`
    select pg_notify(${changesChannel}, json_build_object(
      'household', current_setting('householdr.household_id'),
      'type', ${type}::text,
      'by', ${by ?? null}::text
    )::text)`);
}
