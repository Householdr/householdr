import { credentials } from '@householdr/db';
import { and, eq } from 'drizzle-orm';
import { queueAccountEmail } from './account-emails';
import { passwordBreached, passwordLengthProblem } from './new-password';
import { holdAccount, signedInRecently } from './passkeys';
import type { PasswordResetContext } from './password-reset';
import type { Session } from './sessions';

/** The library's name for a password among an account's ways of signing in. */
const passwordProvider = 'credential';

type ChangePasswordResult =
  | { ok: true }
  /** The sign-in isn't recent: the person confirms it is them first (ADR-0010 §6). */
  | { ok: false; error: 'confirm' }
  /** At least 12 characters and at most 128 (ADR-0010 §2). */
  | { ok: false; error: 'too-short' | 'too-long' }
  /** In a known breach (ADR-0010 §2). */
  | { ok: false; error: 'breached' };

/**
 * Sets a new password for the session's account from its security page: in place of the one it
 * has, or as its first, next to its passkeys (ADR-0010 §2, ADR-0018 §2). It needs a recent sign-in
 * (§6), and is checked as any new password is: at least 12 characters, and not in a known breach.
 * The member is e-mailed that it was set, in the same transaction (§2, ADR-0014 §2). Other devices
 * stay signed in, as nothing in the ADR ends them here; that e-mail and the security page say how.
 *
 * A managed account has no password (ADR-0012 §2, ADR-0010 §7). None exists yet; the work that
 * adds them makes this refuse them.
 */
export async function changePassword(
  context: PasswordResetContext,
  session: Session,
  input: { password?: unknown },
): Promise<ChangePasswordResult> {
  const password = typeof input.password === 'string' ? input.password : '';
  const length = passwordLengthProblem(password);
  if (length) return { ok: false, error: length };
  if (!(await signedInRecently(context, session))) return { ok: false, error: 'confirm' };
  if (await passwordBreached(context, password)) return { ok: false, error: 'breached' };
  const internal = await context.auth.$context;
  const hash = await internal.password.hash(password);
  const at = new Date(context.clock.now().epochMilliseconds);
  await context.db.transaction(async (tx) => {
    // Two changes at once wait for each other, so they never add two password rows. So does a
    // first password a reset link adds at the same moment: its row holds the account for its
    // foreign key until it's committed. A reset that comes second is refused by the database's
    // one-password index, which `setNewPassword` takes as its link having gone.
    await holdAccount(tx, session.accountId);
    const own = and(
      eq(credentials.userId, session.accountId),
      eq(credentials.providerId, passwordProvider),
    );
    const changed = await tx
      .update(credentials)
      .set({ password: hash, updatedAt: at })
      .where(own)
      .returning({ id: credentials.id });
    if (changed.length === 0) {
      // As the library links a password to an account: under the account's own id.
      await tx.insert(credentials).values({
        userId: session.accountId,
        accountId: session.accountId,
        providerId: passwordProvider,
        password: hash,
      });
    }
    await queueAccountEmail(tx, context.queue, session.accountId, 'password-set');
  });
  return { ok: true };
}
