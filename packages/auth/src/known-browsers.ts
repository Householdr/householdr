import type { Clock } from '@householdr/application';
import {
  knownBrowsers,
  sessions,
  type Database,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { and, eq, lte } from 'drizzle-orm';
import { queueAccountEmail } from './account-emails';
import type { CounterKey } from './counter-keys';
import { recordSignIn } from './security-records';
import { isSuspended } from './suspension';

/** How long a browser is known after its last sign-in to the account (ADR-0010 §2). */
const kept = Temporal.Duration.from({ hours: 365 * 24 });

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);

/**
 * Remembers that `client`'s browser signed in to the account, and says whether it is new to it
 * (ADR-0010 §2, clarification). The hash takes the account in too, so what is stored never shows
 * that two accounts share a browser.
 */
export async function rememberBrowser(
  { db, clock, counterKey }: { db: Database | Transaction; clock: Clock; counterKey: CounterKey },
  accountId: string,
  { browser }: { browser?: string },
): Promise<boolean> {
  if (!browser) return false;
  const browserHash = counterKey('sign-in:browser', `${accountId}:${browser}`);
  const usedAt = asDate(clock.now());
  const known = await db
    .update(knownBrowsers)
    .set({ usedAt })
    .where(and(eq(knownBrowsers.accountId, accountId), eq(knownBrowsers.browserHash, browserHash)))
    .returning({ id: knownBrowsers.id });
  if (known.length > 0) return false;
  const added = await db
    .insert(knownBrowsers)
    .values({ accountId, browserHash, usedAt })
    .onConflictDoNothing()
    .returning({ id: knownBrowsers.id });
  return added.length > 0;
}

/**
 * Forgets every browser the account knows but `client`'s, which signing in next then finds known: for
 * whatever gets someone back into their account (ADR-0010 §2, clarification).
 */
export async function knowOnlyThisBrowser(
  context: Parameters<typeof rememberBrowser>[0],
  accountId: string,
  client: { browser?: string },
) {
  await context.db.delete(knownBrowsers).where(eq(knownBrowsers.accountId, accountId));
  await rememberBrowser(context, accountId, client);
}

/**
 * Records a finished sign-in with a password or a passkey (ADR-0012 §2), and e-mails the account's
 * holder if the browser is new to the account (ADR-0010 §2). False if the account is suspended: its
 * new session is ended again, and the app says so (ADR-0018 §8, clarifications).
 */
export async function finishSignIn(
  context: { db: Database; clock: Clock; counterKey: CounterKey; queue: JobQueue },
  accountId: string,
  client: Parameters<typeof recordSignIn>[2] & { browser?: string },
): Promise<boolean> {
  return context.db.transaction(async (tx) => {
    if (await isSuspended(tx, accountId)) {
      await tx.delete(sessions).where(eq(sessions.userId, accountId));
      return false;
    }
    const inTransaction = { ...context, db: tx };
    await recordSignIn(inTransaction, accountId, client);
    if (await rememberBrowser(inTransaction, accountId, client)) {
      await queueAccountEmail(tx, context.queue, accountId, 'new-browser');
    }
    return true;
  });
}

/** Forgets the browsers that last signed in a year ago (ADR-0012 §5). Runs twice harmlessly. */
export async function forgetOldBrowsers({ db, clock }: { db: Database; clock: Clock }) {
  await db
    .delete(knownBrowsers)
    .where(lte(knownBrowsers.usedAt, asDate(clock.now().subtract(kept))));
}
