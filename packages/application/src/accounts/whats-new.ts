import { accounts } from '@householdr/db';
import { and, eq, lt } from 'drizzle-orm';
import { accountHouseholdList } from '../households/membership';
import type { AccountContext } from '../notifications/preferences';

// What's new in the app (ADR-0032). Its entries come with the app, which passes the number of the
// newest one, 0 without any. The account keeps the newest it has seen.

/**
 * Whether the account is an adult's, the only ones with What's new (ADR-0014 §8). No role is stored
 * for an account, so one in no household, which may be a child's, isn't known to be.
 */
async function isAdults({ db, account }: AccountContext) {
  const households = await accountHouseholdList({ db }, account);
  return households.length > 0 && households.every(({ role }) => role !== 'child');
}

/** Whether the account has unread entries up to `newest`, or null if it has no What's new at all. */
export async function whatsNewFor(
  context: AccountContext,
  newest: number,
): Promise<'unread' | 'read' | null> {
  if (newest === 0 || !(await isAdults(context))) return null;
  const [row] = await context.db
    .select({ seen: accounts.whatsNewSeen })
    .from(accounts)
    .where(eq(accounts.id, context.account));
  if (!row) throw new Error('A session without an account.');
  return row.seen < newest ? 'unread' : 'read';
}

type OpenWhatsNewResult = { ok: true } | { ok: false; error: 'not-found' };

/**
 * Opens the entries up to `newest`, which the account has then seen. It never goes back to an older
 * one, such as from a server that still runs the previous release.
 */
export async function openWhatsNew(
  context: AccountContext,
  newest: number,
): Promise<OpenWhatsNewResult> {
  const state = await whatsNewFor(context, newest);
  if (state === null) return { ok: false, error: 'not-found' };
  if (state === 'unread') {
    await context.db
      .update(accounts)
      .set({ whatsNewSeen: newest })
      .where(and(eq(accounts.id, context.account), lt(accounts.whatsNewSeen, newest)));
  }
  return { ok: true };
}
