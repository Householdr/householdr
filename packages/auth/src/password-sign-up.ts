import type { Logger } from '@householdr/application';
import type { BreachCheck } from '@householdr/adapters';
import { countAllowed, credentials, type Transaction } from '@householdr/db';
import { authWithin } from './auth';
import { isCommonPassword } from './common-passwords';
import { cookiesFrom, type Cookie } from './cookies';
import { rememberBrowser } from './known-browsers';
import { signUpLinkId } from './links';
import { passwordBreached } from './new-password';
import {
  NotCreated,
  writeAccount,
  type NewAccount,
  type PasskeySignUpContext,
} from './passkey-sign-up';
import { giveRecoveryCodes, newRecoveryCodesInTurn } from './recovery-codes';
import { recordSignIn } from './security-records';
import type { Client } from './sign-in';
import { signUpLinkAddress } from './sign-up';

/** What signing up with a password needs from the app: also what checks a new one (ADR-0010 §2). */
export interface PasswordSignUpContext extends PasskeySignUpContext {
  checkBreach?: (password: string) => Promise<BreachCheck>;
  logger: Logger;
}

/** Tries to create an account with one sign-up link: 10 an hour (ADR-0017 §5, clarification). */
const perLink = { max: 10, window: Temporal.Duration.from({ hours: 1 }) };

/** The last account in the queue of `inTurn`, whether or not it was created. */
let last: Promise<unknown> = Promise.resolve();

/** Creates one account at a time in this process, in order: hashing takes a thread each (SEC-9). */
function inTurn<Result>(create: () => Promise<Result>): Promise<Result> {
  const created = last.then(create);
  // One that fails lets the next through.
  last = created.catch(() => undefined);
  return created;
}

type CreateAccountResult =
  /** Created and signed in: the new session's cookie, and its recovery codes, shown this once. */
  | { ok: true; cookies: Cookie[]; recoveryCodes: string[] }
  /** As for a passkey (`createAccountWithPasskey`): one answer, whatever the reason. */
  | { ok: false; error: 'expired' }
  /** Among the most used passwords, or in a known breach (ADR-0010 §2). */
  | { ok: false; error: 'breached' }
  /** Too many tries with this link this hour (ADR-0017 §5, clarification). */
  | { ok: false; error: 'wait' };

/**
 * Creates an account from the sign-up link of `token` with a password, the alternative to a passkey
 * (ADR-0010 §1), of a length that was checked. The rest is as `createAccountWithPasskey` does it: in
 * one transaction with what `joined` creates, the link used up, ten recovery codes, the session and
 * the record of this first sign-in, and no e-mail about any of it.
 * The password and the codes are hashed before the transaction, which would hold the link and a
 * connection meanwhile, and for one account at a time (`inTurn`). The caller has looked whether the
 * link works, so nobody else has one hashed.
 */
export async function createAccountWithPassword(
  context: PasswordSignUpContext,
  token: string | undefined,
  account: NewAccount,
  password: string,
  client: Client,
  joined: (tx: Transaction, accountId: string) => Promise<void>,
): Promise<CreateAccountResult> {
  if (!token || token.length > 256) return { ok: false, error: 'expired' };
  if (isCommonPassword(password)) return { ok: false, error: 'breached' };
  // Counted whether or not it succeeds, and before anything slow.
  const tries = [{ key: context.counterKey('sign-ups:link', token), ...perLink }];
  const now = context.clock.now();
  if (!(await context.db.transaction((tx) => countAllowed(tx, tries, now)))) {
    return { ok: false, error: 'wait' };
  }
  if (await passwordBreached(context, password)) return { ok: false, error: 'breached' };
  return inTurn(async () => {
    // It may have been used while this waited, holding no connection.
    if (!(await signUpLinkAddress(context, token))) return { ok: false, error: 'expired' };
    const id = crypto.randomUUID();
    const hash = await (await context.auth.$context).password.hash(password);
    const codes = await newRecoveryCodesInTurn(id);
    try {
      return await context.db.transaction(async (tx) => {
        // The library uses the link up and writes the session through this transaction too.
        const auth = await authWithin(context.auth, tx);
        const internal = await auth.$context;
        const link = await internal.internalAdapter.consumeVerificationValue(signUpLinkId(token));
        // An address that got an account in the meantime is a link that no longer works.
        if (!link || !(await writeAccount(tx, context, { ...account, id, email: link.value }))) {
          throw new NotCreated('expired');
        }
        // As the library links a password to an account: under the account's own id.
        await tx
          .insert(credentials)
          .values({ userId: id, accountId: id, providerId: 'credential', password: hash });
        const recoveryCodes = await giveRecoveryCodes(tx, id, codes);
        await joined(tx, id);
        const { headers } = await auth.api.startFirstSession({
          body: { accountId: id },
          headers: new Headers(client.userAgent ? { 'user-agent': client.userAgent } : {}),
          returnHeaders: true,
        });
        await recordSignIn({ db: tx, clock: context.clock }, id, client);
        // This first sign-in is part of creating the account, so no e-mail says there was one.
        await rememberBrowser({ ...context, db: tx }, id, client);
        return { ok: true, cookies: cookiesFrom(headers), recoveryCodes } as const;
      });
    } catch (error) {
      if (error instanceof NotCreated) return { ok: false, error: 'expired' };
      throw error;
    }
  });
}
