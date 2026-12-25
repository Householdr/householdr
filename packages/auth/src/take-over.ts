import {
  endGuardianship,
  guardiansOf,
  lockHouseholdsOf,
  mayTakeOver,
  resumeInHouseholds,
  tellGuardian,
} from '@householdr/application';
import {
  accountEmails,
  accounts,
  passkeys,
  refusedBy,
  sessions,
  verifications,
  type Transaction,
} from '@householdr/db';
import { eq } from 'drizzle-orm';
import * as v from 'valibot';
import { forgetEmailChanges, resetToken } from './account-emails';
import {
  emailChangeLink,
  sendAddressLink,
  type EmailChangeContext,
  type EmailChangeRequestResult,
  type EmailChangeResult,
} from './email-change';
import { checkFactor, type Factor } from './factor';
import { AccountGone, holdAccount } from './holds';
import { addingConfirmationsOf, approvedByGuardian } from './passkeys';
import type { Terms } from './passkey-sign-up';
import type { Session } from './sessions';
import { signUpRequest } from './sign-up';
import { holdSuspension } from './suspension';

// A child takes over their managed account from its guardians, from the consent age (ADR-0010 §7).

/**
 * Asks to take over the managed account of `session` with `input.email` as its address: it gets the
 * link that a new address of any account gets, within the same limits and with the same answer for
 * an address that has an account (`sendAddressLink`). It shows it is the child as adding a passkey
 * does: a guardian approved this device in the last 10 minutes, or one of the account's passkeys
 * (ADR-0010 §7, clarifications). Until the link is confirmed, nothing changes.
 */
export async function requestTakeOver(
  context: EmailChangeContext,
  session: Session,
  input: unknown,
  factor: Factor,
): Promise<EmailChangeRequestResult> {
  if (!(await mayTakeOver(context, session.accountId))) return { ok: false, error: 'not-allowed' };
  const parsed = v.safeParse(signUpRequest, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  if (!(await approvedByGuardian(context, session))) {
    const checked = await checkFactor(context, session, 'take-over', factor);
    if (!checked.ok) return checked;
  }
  return sendAddressLink(context, session, parsed.output.email);
}

type TakeOverResult =
  /** Done: a token to make the way to sign in with, as that of a reset link (ADR-0010 §8). */
  | { ok: true; token: string }
  /** The child has to accept the instance's terms; the link still works. */
  | { ok: false; error: 'terms' }
  | Extract<EmailChangeResult, { ok: false }>;

/** What confirming needs besides: the instance's terms, which the child accepts, if it has them. */
type TakeOverContext = EmailChangeContext & { terms: Terms | null };

/** The link no longer fits the account, thrown so that nothing is kept. */
class NotTakenOver extends Error {}

/**
 * Makes the managed account of `session` the child's own, with the address that the link with `token`
 * was sent to, once and all at once (ADR-0010 §7, clarification). Its guardians no longer run it, and
 * are each e-mailed. Every passkey and session goes, this one too, so nobody has a way in but the
 * child, who makes one with the token this gives, or later with a reset link to the address. A link
 * that was used, or that no longer fits the account, changes nothing: the account isn't managed any
 * more, is gone or suspended, or its child isn't of the consent age. The child accepts the terms, as
 * whoever makes an account does (§1, clarification), and the account keeps which version, and when.
 */
export async function takeOver(
  context: TakeOverContext,
  session: Session,
  token: string | undefined,
  { terms = false }: { terms?: boolean } = {},
): Promise<TakeOverResult> {
  const link = await emailChangeLink(context, token);
  if (!link) return { ok: false, error: 'expired' };
  if (link.accountId !== session.accountId) return { ok: false, error: 'other-account' };
  if (context.terms && !terms) return { ok: false, error: 'terms' };
  try {
    return { ok: true, token: await taken(context, session, link) };
  } catch (error) {
    if (error instanceof AccountGone || error instanceof NotTakenOver) {
      return { ok: false, error: 'expired' };
    }
    // Another account got the address in the meantime. The link is kept, and says so again.
    if (refusedBy(error, 'accounts_email_unique')) return { ok: false, error: 'taken' };
    throw error;
  }
}

/** Takes the account over in one transaction, and gives the token to make a way to sign in with. */
function taken(
  { auth, db, clock, queue, terms }: TakeOverContext,
  { id: sessionId, accountId }: Session,
  link: { id: string; email: string },
): Promise<string> {
  return db.transaction(async (tx) => {
    // The households first, then what an account's changes hold, in their order (`holds.ts`).
    await lockHouseholdsOf(tx, accountId);
    // Also those for the guardians that aren't passed on yet, which would go to the child now.
    await tx.delete(accountEmails).where(eq(accountEmails.accountId, accountId));
    // A second confirmation of the link waits here, and then finds it gone.
    const used = await tx
      .delete(verifications)
      .where(eq(verifications.id, link.id))
      .returning({ id: verifications.id });
    if (used.length === 0) throw new NotTakenOver();
    await forgetEmailChanges(tx, accountId);
    await tx.delete(verifications).where(addingConfirmationsOf(accountId));
    await holdWithGuardians(tx, accountId);
    const ended = await tx
      .delete(sessions)
      .where(eq(sessions.userId, accountId))
      .returning({ id: sessions.id });
    const by =
      ended.some(({ id }) => id === sessionId) && !(await holdSuspension(tx, accountId))
        ? await mayTakeOver({ db: tx, clock }, accountId)
        : null;
    if (!by) throw new NotTakenOver();
    const guardians = await endGuardianship(tx, accountId);
    const now = new Date(clock.now().epochMilliseconds);
    const makeOwn = async () => {
      await tx
        .update(accounts)
        .set({
          managed: false,
          email: link.email,
          emailVerified: true,
          ...(terms && { termsVersion: terms.version, termsAcceptedAt: now }),
          updatedAt: now,
        })
        .where(eq(accounts.id, accountId));
    };
    // An adult can run a household from now on, which goes on if nobody could (ADR-0018 §8).
    if (by === 'adult') await resumeInHouseholds(tx, clock, accountId, makeOwn);
    else await makeOwn();
    await tx.delete(passkeys).where(eq(passkeys.userId, accountId));
    for (const guardian of guardians) {
      await tellGuardian(tx, { queue, clock }, guardian, 'child-took-over');
    }
    return resetToken(tx, auth, link.email);
  });
}

/**
 * Holds the child's account, and its guardians' as an e-mail to them does, by id: none of them is
 * deleted before the e-mails refer to them.
 */
async function holdWithGuardians(tx: Transaction, child: string) {
  for (const id of [child, ...(await guardiansOf(tx, child))].toSorted()) {
    if (id === child) await holdAccount(tx, child);
    else {
      await tx
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.id, id))
        .for('key share');
    }
  }
}
