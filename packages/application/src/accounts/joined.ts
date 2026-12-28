import {
  accountDataHouseholds,
  households,
  inHousehold,
  type Database,
  type Transaction,
} from '@householdr/db';

/**
 * An account joined a household while it was being changed in all of them, whose lock comes before the
 * account's: the change starts again.
 */
class Joined extends Error {
  constructor() {
    super('It joined a household meanwhile.');
  }
}

/**
 * Locks every household that holds something of `account` until `tx` ends, by id, before the account
 * itself, as everything that needs both does; closed ones too, as those can be restored (ADR-0012 §6).
 * Gives their ids, without one that was deleted since it was listed.
 */
export async function holdHomes(tx: Transaction, account: string): Promise<string[]> {
  const homes: string[] = [];
  for (const id of (await accountDataHouseholds(tx, account)).toSorted()) {
    const [held] = await inHousehold(tx, id, (own) =>
      own.select({ id: households.id }).from(households).for('no key update'),
    );
    if (held) homes.push(id);
  }
  return homes;
}

/** Throws `Joined` if `account`, which is held by now, joined a household besides the held `homes`. */
export async function sameHomes(tx: Transaction, account: string, homes: readonly string[]) {
  if ((await accountDataHouseholds(tx, account)).some((id) => !homes.includes(id))) {
    throw new Joined();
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
