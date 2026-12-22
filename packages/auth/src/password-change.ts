import { credentials } from '@householdr/db';
import { and, eq, isNotNull } from 'drizzle-orm';
import { queueAccountEmail } from './account-emails';
import { signedInRecently } from './passkeys';
import type { PasswordResetContext } from './password-reset';
import type { Session } from './sessions';

/** The library's name for a password among an account's ways of signing in. */
const passwordProvider = 'credential';

/**
 * Whether the session's account has a password, so its security page offers to change it, or to
 * add one next to its passkeys (ADR-0010 §2).
 */
export async function accountHasPassword(
  context: Pick<PasswordResetContext, 'db'>,
  session: Session,
): Promise<boolean> {
  const [row] = await context.db
    .select({ id: credentials.id })
    .from(credentials)
    .where(and(eq(credentials.userId, session.accountId), isNotNull(credentials.password)))
    .limit(1);
  return row !== undefined;
}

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
 */
export async function changePassword(
  context: PasswordResetContext,
  session: Session,
  input: { password?: unknown },
): Promise<ChangePasswordResult> {
  const password = typeof input.password === 'string' ? input.password : '';
  // In UTF-16 units, as the form's limits, sign-in and the library count, so they all agree.
  if (password.length < 12) return { ok: false, error: 'too-short' };
  if (password.length > 128) return { ok: false, error: 'too-long' };
  if (!(await signedInRecently(context, session))) return { ok: false, error: 'confirm' };
  if (context.checkBreach) {
    const breach = await context.checkBreach(password);
    if (breach === 'breached') return { ok: false, error: 'breached' };
    // Unchecked, a password is accepted; the miss is logged with nothing about whose it is
    // (ADR-0010 §2, clarification).
    if (breach === 'unknown') context.logger.warn('password.breach-check-missed');
  }
  const internal = await context.auth.$context;
  const hash = await internal.password.hash(password);
  const at = new Date(context.clock.now().epochMilliseconds);
  await context.db.transaction(async (tx) => {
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
