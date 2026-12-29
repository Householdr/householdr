import { accessKeys, credentials, verifications } from '@householdr/db';
import { eq, sql } from 'drizzle-orm';
import { forgetEmailChanges, queueAccountEmail } from './account-emails';
import { setSinceRecovery } from './code-recovery';
import { checkFactor, type Factor, type FactorFailure } from './factor';
import { whileSignedIn } from './holds';
import { passwordBreached, passwordLengthProblem } from './new-password';
import { addingConfirmationsOf } from './passkeys';
import type { PasswordResetContext } from './password-reset';
import type { Session } from './sessions';

/** The library's name for a password among an account's ways of signing in. */
const passwordProvider = 'credential';

type ChangePasswordResult =
  | { ok: true }
  | FactorFailure
  /** At least 12 characters and at most 128 (ADR-0010 §2). */
  | { ok: false; error: 'too-short' | 'too-long' }
  /** In a known breach (ADR-0010 §2). */
  | { ok: false; error: 'breached' };

/**
 * Sets a new password for the session's account from its security page: in place of the one it
 * has, or as its first, next to its passkeys (ADR-0010 §2, ADR-0018 §2). It needs one of the
 * account's factors (ADR-0028 §3), and is checked as any new password is, before the factor is: at
 * least 12 characters, and not in a known breach. What was confirmed with a factor from before it and
 * isn't finished yet goes: a change of address and adding a passkey start again with a factor.
 * The member is e-mailed that it was set, in the same transaction (§2, ADR-0014 §2). Other devices
 * stay signed in, as nothing in the ADR ends them here; that e-mail and the security page say how. The
 * account's access keys do end (ADR-0025 §2).
 *
 * A managed account has no password, so it is refused (ADR-0012 §2, ADR-0010 §7).
 */
export async function changePassword(
  context: PasswordResetContext,
  session: Session,
  input: { password?: unknown },
  factor: Factor,
): Promise<ChangePasswordResult> {
  const password = typeof input.password === 'string' ? input.password : '';
  const length = passwordLengthProblem(password);
  if (length) return { ok: false, error: length };
  if (await passwordBreached(context, password)) return { ok: false, error: 'breached' };
  const checked = await checkFactor(context, session, 'password', factor);
  if (!checked.ok) return checked;
  const internal = await context.auth.$context;
  const hash = await internal.password.hash(password);
  const updatedAt = setSinceRecovery(
    session.accountId,
    new Date(context.clock.now().epochMilliseconds),
  );
  return whileSignedIn(context, session, async (tx, hold) => {
    // First, since adding a first password holds the account's key, which confirming a new address
    // waits for while it holds its link.
    await forgetEmailChanges(tx, session.accountId);
    await tx.delete(verifications).where(addingConfirmationsOf(session.accountId));
    await hold();
    await tx.delete(accessKeys).where(eq(accessKeys.accountId, session.accountId));
    // One statement adds the password or replaces it. A first password that another change adds at
    // the same moment is in the database's one-password index before it's committed: this waits for
    // it there, then replaces it. So it takes no lock on the account that such a row's foreign key
    // would wait for, and `hold` doesn't either: the row checks its key only after the index, and
    // the two would wait for each other in a circle. A reset holds the account, so one that comes
    // second waits for `hold` and then replaces the password.
    await tx
      .insert(credentials)
      // As the library links a password to an account: under the account's own id.
      .values({
        userId: session.accountId,
        accountId: session.accountId,
        providerId: passwordProvider,
        password: hash,
        updatedAt,
      })
      .onConflictDoUpdate({
        target: credentials.userId,
        // The index's own condition, as written, for the database to find the index by.
        targetWhere: sql`${credentials.providerId} = 'credential'`,
        set: { password: hash, updatedAt },
      });
    await queueAccountEmail(tx, context.queue, session.accountId, 'password-set');
    return { ok: true } as const;
  });
}
