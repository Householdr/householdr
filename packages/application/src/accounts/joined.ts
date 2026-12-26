import type { Database, Transaction } from '@householdr/db';

/**
 * An account joined a household while it was being changed in all of them, whose lock comes before the
 * account's: the change starts again.
 */
export class Joined extends Error {
  constructor() {
    super('It joined a household meanwhile.');
  }
}

/** How often it is tried again when the account joins a household meanwhile. */
const attempts = 3;

/** Does `work` in a transaction, and again when an account joined a household meanwhile (`Joined`). */
export async function againIfJoined<T>(
  db: Database,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await db.transaction(work);
    } catch (error) {
      if (!(error instanceof Joined) || attempt === attempts) throw error;
    }
  }
}
