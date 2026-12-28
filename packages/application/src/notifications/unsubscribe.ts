import { createHash, randomBytes } from 'node:crypto';
import {
  accounts,
  nextVersion,
  notificationPreferences,
  unsubscribeTokens,
  type Database,
  type Transaction,
} from '@householdr/db';
import { withoutEmail } from '@householdr/domain';
import { and, eq, gt, inArray, lte } from 'drizzle-orm';
import * as v from 'valibot';
import type { Clock } from '../ports';
import { savedOf } from './preferences';

/** How long an unsubscribe link works at least, from its e-mail (ADR-0017 §4, clarifications). */
const lifetime = { hours: 30 * 24 };

/**
 * When the link of an e-mail sent at `sent` expires: once its days are over and the day they end on
 * is too, in UTC, so what is stored doesn't show when the e-mail went (ADR-0012 §5, clarification).
 */
const expiryOf = (sent: Temporal.Instant) =>
  sent.add(lifetime).round({ smallestUnit: 'hour', roundingIncrement: 24, roundingMode: 'ceil' });

const hashOf = (token: string) => createHash('sha256').update(token).digest('base64url');

/** What opening and using an unsubscribe link need: no signed-in account. */
interface UnsubscribeContext {
  db: Database;
  clock: Clock;
}

/**
 * Holds `account` before any of its links, as their foreign key holds it. Confirming a new address
 * holds the account and then drops its links, so the other way round the two could wait for each
 * other.
 */
const holdAccount = (tx: Transaction, account: string) =>
  tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, account)).for('key share');

/** Deletes the links that expired by `now`, but for those another change holds. */
async function deleteExpired(db: Database | Transaction, now: Temporal.Instant): Promise<number> {
  const expired = db
    .select({ tokenHash: unsubscribeTokens.tokenHash })
    .from(unsubscribeTokens)
    .where(lte(unsubscribeTokens.expiresAt, new Date(now.epochMilliseconds)))
    .for('update', { skipLocked: true });
  const { rowCount } = await db
    .delete(unsubscribeTokens)
    .where(inArray(unsubscribeTokens.tokenHash, expired));
  return rowCount ?? 0;
}

/**
 * Deletes the unsubscribe links that expired, and returns how many (ADR-0012 §5, clarifications).
 * Those another change holds are left for the next time. Runs twice harmlessly.
 */
export const deleteExpiredUnsubscribeLinks = ({ db, clock }: UnsubscribeContext) =>
  deleteExpired(db, clock.now());

/**
 * A new unsubscribe link's token for `account`, for an e-mail sent at `now` (ADR-0014 §6, ADR-0017
 * §4, clarifications): random, stored only as its hash, until `expiryOf`. Expired ones go as it is
 * made, but for those another change holds, which are left for the next time.
 */
export async function newUnsubscribeToken(
  tx: Transaction,
  account: string,
  now: Temporal.Instant,
): Promise<string> {
  await holdAccount(tx, account);
  await deleteExpired(tx, now);
  const token = randomBytes(32).toString('base64url');
  await tx.insert(unsubscribeTokens).values({
    tokenHash: hashOf(token),
    accountId: account,
    expiresAt: new Date(expiryOf(now).epochMilliseconds),
  });
  return token;
}

const tokenInput = v.pipe(v.string(), v.minLength(1), v.maxLength(200));

/** The account whose unsubscribe link `token` is, while it works. */
async function accountOf(db: Database | Transaction, token: unknown, now: Temporal.Instant) {
  const parsed = v.safeParse(tokenInput, token);
  if (!parsed.success) return null;
  const [row] = await db
    .select({ account: unsubscribeTokens.accountId })
    .from(unsubscribeTokens)
    .where(
      and(
        eq(unsubscribeTokens.tokenHash, hashOf(parsed.output)),
        gt(unsubscribeTokens.expiresAt, new Date(now.epochMilliseconds)),
      ),
    );
  return row?.account ?? null;
}

/**
 * Whether unsubscribe link `token` still works, for its page to say so before anything is pressed.
 * Opening the link changes nothing, since mail filters open links too (ADR-0014 §6, clarification).
 */
export async function unsubscribeLinkWorks(
  context: UnsubscribeContext,
  token: unknown,
): Promise<boolean> {
  return (await accountOf(context.db, token, context.clock.now())) !== null;
}

type UnsubscribeResult =
  | { ok: true }
  /** Not a link that works: used, expired, sent to an old address, or never made. */
  | { ok: false; error: 'expired' };

/**
 * The one-click unsubscribe (ADR-0014 §6, clarification): without signing in, turns off every e-mail
 * choice of the account whose link `token` is, the e-mail fallback and the weekly summary. Account
 * and security e-mails keep coming. The link works once; the settings page then shows the choices as
 * they are.
 */
export async function unsubscribe(
  context: UnsubscribeContext,
  token: unknown,
): Promise<UnsubscribeResult> {
  return context.db.transaction(async (tx): Promise<UnsubscribeResult> => {
    const account = await accountOf(tx, token, context.clock.now());
    if (account === null) return { ok: false, error: 'expired' };
    await holdAccount(tx, account);
    const used = await tx
      .delete(unsubscribeTokens)
      .where(eq(unsubscribeTokens.tokenHash, hashOf(String(token))))
      .returning({ account: unsubscribeTokens.accountId });
    // Used in the meantime, or dropped with the address it was sent to (ADR-0010 §1, ADR-0018 §2).
    if (used.length === 0) return { ok: false, error: 'expired' };
    const saved = await savedOf(tx, account);
    const { channels, emailFallback } = withoutEmail(saved);
    const values = {
      channels,
      quietStart: saved.quietHours.start.toString({ smallestUnit: 'minute' }),
      quietEnd: saved.quietHours.end.toString({ smallestUnit: 'minute' }),
      emailFallback,
      weekSummarySince: null,
    };
    const table = {
      id: notificationPreferences.accountId,
      version: notificationPreferences.version,
    };
    await tx
      .insert(notificationPreferences)
      .values({ accountId: account, ...values, version: 1 })
      .onConflictDoUpdate({
        target: notificationPreferences.accountId,
        set: { channels, emailFallback, weekSummarySince: null, version: nextVersion(table) },
      });
    return { ok: true };
  });
}
