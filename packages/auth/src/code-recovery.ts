import { randomBytes, randomUUID } from 'node:crypto';
import { accounts, withdrawAttempt, type JobQueue, type Transaction } from '@householdr/db';
import { eq } from 'drizzle-orm';
import * as v from 'valibot';
import type { Auth } from './auth';
import { codeLinkId, codeLinkValue, resetLinkId } from './links';
import {
  recoveryCode,
  unusedRecoveryCode,
  useRecoveryCodeOf,
  type NewCodes,
} from './recovery-codes';
import { countSignIn, passwordSignIn, type Client, type SignInContext } from './sign-in';
import { isSuspended } from './suspension';

/** What the form for getting back in sends (CODE-12). */
const codeEntry = v.object({ email: passwordSignIn.entries.email, code: recoveryCode });

/** How long a new password or passkey can be set after the code: as long as a reset link works. */
const lifetime = Temporal.Duration.from({ minutes: 30 });

export type CodeRecoveryResult =
  /** The token that a new password or passkey is set with, as with a reset link's (ADR-0010 §8). */
  | { ok: true; token: string }
  /** Whichever it was: it never shows whether an address has an account (ADR-0010 §2). */
  | { ok: false; error: 'incorrect' }
  /** The code was right, but the account is suspended (ADR-0018 §8, clarifications). */
  | { ok: false; error: 'suspended' }
  /** Turned away unchecked, after repeated failures (ADR-0010 §2, clarification). */
  | { ok: false; error: 'wait'; until: Temporal.Instant };

/**
 * Gets someone back into their account with its e-mail address and one recovery code, also with
 * two-factor on (ADR-0030 §1). Wrong ones count as failed sign-ins (ADR-0010 §2). Nothing changes
 * yet, and the code is used up only with the new password or passkey, so who stops halfway loses
 * nothing.
 */
export async function recoverWithCode(
  context: SignInContext,
  input: unknown,
  client: Client,
): Promise<CodeRecoveryResult> {
  const parsed = v.safeParse(codeEntry, input);
  // Nothing was checked, so there is nothing to count.
  if (!parsed.success) return { ok: false, error: 'incorrect' };
  const { email, code } = parsed.output;
  const { attempt, emailKey, addressKey } = await countSignIn(context, email, client);
  if ('waitUntil' in attempt) return { ok: false, error: 'wait', until: attempt.waitUntil };
  const [account] = await context.db
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.email, email));
  // Without an account the code is checked all the same, so the answer takes as long.
  const hash = await unusedRecoveryCode(context, account?.id ?? randomUUID(), code);
  if (!account || !hash) return { ok: false, error: 'incorrect' };
  await withdrawAttempt(context.db, attempt.counted, emailKey);
  await withdrawAttempt(context.db, attempt.counted, addressKey);
  if (await isSuspended(context.db, account.id)) return { ok: false, error: 'suspended' };
  const token = randomBytes(32).toString('base64url');
  const internal = await context.auth.$context;
  // By the system's clock, which the library's clean-up goes by.
  const expiresAt = Temporal.Now.instant().add(lifetime);
  await internal.internalAdapter.createVerificationValue({
    identifier: codeLinkId(token),
    value: codeLinkValue(account.id, hash),
    expiresAt: new Date(expiresAt.epochMilliseconds),
  });
  return { ok: true, token };
}

/** The code was used or replaced, or the account suspended, since its token was given. */
export class CodeUsed extends Error {}

/**
 * Uses up the recovery code that `token` was given for, inside `tx`, which holds the account, and
 * makes the token a reset link's, for what sets the new password or passkey to use up. `auth` works
 * through `tx` too.
 */
export async function redeemCode(
  tx: Transaction,
  auth: Auth,
  token: string,
  accountId: string,
  queue: JobQueue,
): Promise<NewCodes> {
  const { internalAdapter } = await auth.$context;
  const link = await internalAdapter.consumeVerificationValue(codeLinkId(token));
  const [, hash = ''] = link?.value.split(' ') ?? [];
  const { ok, ...rest } = await useRecoveryCodeOf(tx, accountId, hash, { queue });
  // One suspended meanwhile keeps its code, as nothing of this is kept.
  if (!link || !ok || (await isSuspended(tx, accountId)))
    throw new CodeUsed('The recovery code can’t be used any more.');
  await internalAdapter.createVerificationValue({
    identifier: resetLinkId(token),
    value: accountId,
    expiresAt: link.expiresAt,
  });
  return 'recoveryCodes' in rest ? rest : {};
}
