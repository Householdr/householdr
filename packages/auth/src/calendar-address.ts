import { randomBytes } from 'node:crypto';
import {
  calendarTokenHash,
  isChildAnywhere,
  recoveryWait,
  utcDay,
  type RecoveryWaits,
} from '@householdr/application';
import { calendarAddresses, countAllowed, type JobQueue } from '@householdr/db';
import { eq } from 'drizzle-orm';
import { queueAccountEmail } from './account-emails';
import type { CounterKey } from './counter-keys';
import { holdAccount, whileSignedIn } from './holds';
import { signedInRecently } from './passkeys';
import type { Session, SessionsContext } from './sessions';

/** Where the account's calendar stands: when its address was made, if it has one (ADR-0041 §2). */
export interface CalendarAddress {
  madeOn: Temporal.PlainDate | null;
  /** Whether to confirm it is them before making one (ADR-0010 §6). */
  confirm: boolean;
}

/** The address of the account's calendar, for its page; null for a child, who has none (§3). */
export async function calendarAddressOf(
  context: SessionsContext,
  session: Session,
): Promise<CalendarAddress | null> {
  if (await isChildAnywhere(context.db, session.accountId)) return null;
  const [address] = await context.db
    .select({ madeOn: calendarAddresses.madeOn })
    .from(calendarAddresses)
    .where(eq(calendarAddresses.accountId, session.accountId));
  return {
    madeOn: address ? Temporal.PlainDate.from(address.madeOn) : null,
    confirm: !(await signedInRecently(context, session)),
  };
}

type MakeCalendarAddressResult =
  /** The address's token, to show this once: only its hash is stored. */
  | { ok: true; token: string }
  /** A child's account (§3). */
  | { ok: false; error: 'not-allowed' }
  /** The sign-in isn't recent, or ended: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' }
  | RecoveryWaits
  /** The account made too many in a short time (SEC-9). */
  | { ok: false; error: 'later' };

/**
 * Makes an address for the account's calendar, in place of any it has, and e-mails its holder that
 * one was made (ADR-0041 §2). The session has to stand until it is there, so signing the other
 * devices out leaves none that one of them was just making. Each sends an e-mail, so an account
 * makes at most 3 in an hour and 12 a day, as with copies of its data (SEC-9, ADR-0017 §5).
 */
export async function makeCalendarAddress(
  context: SessionsContext & { queue: JobQueue; counterKey: CounterKey },
  session: Session,
): Promise<MakeCalendarAddressResult> {
  const { db, clock, queue, counterKey } = context;
  const { accountId } = session;
  if (await isChildAnywhere(db, accountId)) return { ok: false, error: 'not-allowed' };
  if (await recoveryWait(context, accountId)) return { ok: false, error: 'recovery-wait' };
  if (!(await signedInRecently(context, session))) return { ok: false, error: 'not-recent' };
  const token = randomBytes(32).toString('base64url');
  const made = { tokenHash: calendarTokenHash(token), madeOn: utcDay(clock) };
  const allowances = [
    { key: counterKey('calendar-addresses:hour', accountId), max: 3, hours: 1 },
    { key: counterKey('calendar-addresses:day', accountId), max: 12, hours: 24 },
  ].map(({ hours, ...limit }) => ({ ...limit, window: Temporal.Duration.from({ hours }) }));
  const result = await whileSignedIn(context, session, async (tx, hold) => {
    // Whatever ends the address, or the sessions, comes before or after.
    await holdAccount(tx, accountId);
    await hold();
    if (!(await countAllowed(tx, allowances, clock.now()))) {
      return { ok: false, error: 'later' } as const;
    }
    await tx
      .insert(calendarAddresses)
      .values({ accountId, ...made })
      .onConflictDoUpdate({ target: calendarAddresses.accountId, set: made });
    await queueAccountEmail(tx, queue, accountId, 'calendar-address-made');
    return { ok: true, token } as const;
  });
  if (!result.ok && result.error === 'factor') return { ok: false, error: 'not-recent' };
  return result;
}

/** Ends the address of the account's calendar, if it has one (ADR-0041 §2). */
export async function endCalendarAddress({ db }: SessionsContext, { accountId }: Session) {
  await db.delete(calendarAddresses).where(eq(calendarAddresses.accountId, accountId));
}
