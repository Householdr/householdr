import { canForGuarded, managedChildrenInHouseholds } from '@householdr/application';
import { passkeys, sessions, type JobQueue, type Transaction } from '@householdr/db';
import { and, desc, eq, gt } from 'drizzle-orm';
import * as v from 'valibot';
import { holdForDeletion } from './account-deletion';
import { queueAccountEmail } from './account-emails';
import { AccountGone, holdAccount } from './holds';
import { passkeyToRemove, signedInRecently } from './passkeys';
import { deviceToSignOut, sessionStands, type Session, type SessionsContext } from './sessions';

/** A device or passkey of a child, as their guardian sees it (ADR-0010 §7). */
interface ChildsDevice {
  id: string;
  browser: string | null;
  system: string | null;
  /** When the device signed in, or the passkey was added; never when it was last used. */
  since: Temporal.Instant;
}

/** A child's managed account, as each of its guardians sees it. */
export interface GuardedChild {
  id: string;
  name: string;
  /** The names of the households the child is in with this guardian. */
  households: string[];
  devices: ChildsDevice[];
  passkeys: ChildsDevice[];
}

/**
 * The children `guardian` runs the managed account of, by name, each with every device it is signed
 * in on and its passkeys, the newest first (ADR-0010 §7, ADR-0018 §6): none without two factors, or
 * while risky actions wait after a recovery (ADR-0010 §3, ADR-0030 §2). When a device was last used
 * stays out, as it would show when the child was online (ADR-0018 §3).
 */
export async function guardedChildren(
  context: SessionsContext,
  guardian: string,
): Promise<GuardedChild[]> {
  const { db, clock } = context;
  const children = await managedChildrenInHouseholds(context, guardian);
  const now = new Date(clock.now().epochMilliseconds);
  const shown = await Promise.all(
    children.map(async (child) => {
      if (!(await canForGuarded(context, guardian, 'account.sessions', child.id))) return [];
      const devices = await db
        .select({
          id: sessions.id,
          browser: sessions.browser,
          system: sessions.system,
          since: sessions.createdAt,
        })
        .from(sessions)
        .where(and(eq(sessions.userId, child.id), gt(sessions.expiresAt, now)))
        .orderBy(desc(sessions.createdAt), sessions.id);
      const added = await db
        .select({
          id: passkeys.id,
          browser: passkeys.browser,
          system: passkeys.system,
          since: passkeys.createdAt,
        })
        .from(passkeys)
        .where(eq(passkeys.userId, child.id))
        .orderBy(desc(passkeys.createdAt), passkeys.id);
      return [{ ...child, devices: devices.map(asSeen), passkeys: added.map(asSeen) }];
    }),
  );
  return shown.flat();
}

const asSeen = ({ since, ...row }: Omit<ChildsDevice, 'since'> & { since: Date }) => ({
  ...row,
  since: Temporal.Instant.fromEpochMilliseconds(since.getTime()),
});

export type GuardedChangeResult =
  | { ok: true }
  /** Not a child whose guardian they are, or they have no two factors now (ADR-0010 §3, §7). */
  | { ok: false; error: 'not-allowed' }
  /** Not this child's, or already gone. */
  | { ok: false; error: 'not-found' };

/** Whose device or passkey it is, as the page sends it (CODE-12). */
const ofChild = v.object({ child: v.pipe(v.string(), v.uuid()) });

/**
 * Makes a change to a child's managed account for `guardian`, if they may do `action` to it. The
 * account is held first, as collecting a session does, so both see the same guardians.
 */
async function forChild(
  { db, clock }: SessionsContext,
  guardian: string,
  action: 'account.sessions' | 'account.passkeys',
  input: unknown,
  change: (tx: Transaction, child: string) => Promise<boolean>,
): Promise<GuardedChangeResult> {
  const refused = { ok: false, error: 'not-allowed' } as const;
  const parsed = v.safeParse(ofChild, input);
  if (!parsed.success) return refused;
  const { child } = parsed.output;
  try {
    return await db.transaction(async (tx) => {
      await holdAccount(tx, child);
      if (!(await canForGuarded({ db: tx, clock }, guardian, action, child))) return refused;
      return (await change(tx, child)) ? { ok: true } : { ok: false, error: 'not-found' };
    });
  } catch (error) {
    if (error instanceof AccountGone) return refused;
    throw error;
  }
}

/** Signs a child's device out, for one of their guardians (ADR-0010 §7, ADR-0018 §6). */
export async function signOutChildsDevice(
  context: SessionsContext,
  guardian: string,
  input: unknown,
): Promise<GuardedChangeResult> {
  return forChild(context, guardian, 'account.sessions', input, async (tx, child) => {
    const parsed = v.safeParse(deviceToSignOut, input);
    if (!parsed.success) return false;
    const ended = await tx
      .delete(sessions)
      .where(and(eq(sessions.id, parsed.output.session), eq(sessions.userId, child)))
      .returning({ id: sessions.id });
    return ended.length > 0;
  });
}

/**
 * Removes a child's passkey, for one of their guardians. It asks for no factor, as a managed
 * account's sign-in methods are its guardians' (ADR-0028 §3), and it only takes a way in away:
 * a guardian approves a device to give one back (ADR-0010 §7). Every guardian is e-mailed.
 */
export async function removeChildsPasskey(
  context: SessionsContext & { queue: JobQueue },
  guardian: string,
  input: unknown,
): Promise<GuardedChangeResult> {
  return forChild(context, guardian, 'account.passkeys', input, async (tx, child) => {
    const parsed = v.safeParse(passkeyToRemove, input);
    if (!parsed.success) return false;
    const removed = await tx
      .delete(passkeys)
      .where(and(eq(passkeys.id, parsed.output.passkey), eq(passkeys.userId, child)))
      .returning({ id: passkeys.id });
    if (removed.length === 0) return false;
    await queueAccountEmail(tx, context.queue, child, 'passkey-removed');
    return true;
  });
}

/**
 * What deleting the managed account `child` takes, for the guardian signed in with `session`
 * (ADR-0033): the use case decides whether they may, and a sign-in of theirs has to be recent.
 */
export async function deletionByGuardian(
  { db, clock, queue }: SessionsContext & { queue: JobQueue },
  session: Session,
  child: string,
) {
  return {
    ...{ db, clock, queue, account: child, guardian: session.accountId },
    recentSignIn: await signedInRecently({ db, clock }, session),
    holdAccount: (tx: Transaction) =>
      holdForDeletion(tx, {
        accountId: child,
        stillDue: () => sessionStands({ db: tx, clock }, session),
      }),
  };
}
