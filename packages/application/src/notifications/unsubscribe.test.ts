import { accounts, unsubscribeTokens, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  deleteExpiredUnsubscribeLinks,
  newUnsubscribeToken,
  unsubscribeLinkWorks,
} from './unsubscribe';

// Unsubscribe links go once they expire (ADR-0012 §5, clarifications), on a real database (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const at = (moment: string) => ({ db, clock: { now: () => Temporal.Instant.from(moment) } });

describe('deleteExpiredUnsubscribeLinks (ADR-0012 §5, clarifications)', () => {
  it('deletes a link once its last day is over, but for one another change holds', async () => {
    const [account] = await db
      .insert(accounts)
      .values({ name: 'Pat', email: 'pat@example.org', culture: 'en-BE' })
      .returning({ id: accounts.id });
    if (!account) throw new Error('No account');
    const link = (sent: string) =>
      db.transaction((tx) => newUnsubscribeToken(tx, account.id, Temporal.Instant.from(sent)));
    await link('2026-10-08T08:00:00Z');
    const later = await link('2026-10-09T08:00:00Z');

    expect(await deleteExpiredUnsubscribeLinks(at('2026-11-07T23:59:59Z'))).toBe(0);
    const over = at('2026-11-08T00:00:00Z');
    await db.transaction(async (tx) => {
      const { accountId } = unsubscribeTokens;
      await tx.select().from(unsubscribeTokens).where(eq(accountId, account.id)).for('update');
      expect(await deleteExpiredUnsubscribeLinks(over)).toBe(0);
    });
    expect(await deleteExpiredUnsubscribeLinks(over)).toBe(1);
    expect(await unsubscribeLinkWorks(over, later)).toBe(true);
  });
});
