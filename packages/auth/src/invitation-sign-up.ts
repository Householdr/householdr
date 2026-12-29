import {
  acceptInvitation,
  nameField,
  offeredLanguages,
  openInvitation,
  type Flags,
  type InvitationContext,
} from '@householdr/application';
import type { JobQueue, Transaction } from '@householdr/db';
import * as v from 'valibot';
import type { Cookie } from './cookies';
import {
  createAccountWithPasskey,
  NotCreated,
  signUpPasskeyOptions,
  type PasskeySignUpContext,
} from './passkey-sign-up';
import { passwordLengthProblem, type PasswordProblem } from './new-password';
import { createAccountWithPassword, type PasswordSignUpContext } from './password-sign-up';
import type { Client } from './sign-in';
import { signUpLinkAddress } from './sign-up';

/** What joining a household with a new account needs from the app. */
export type InvitationSignUpContext = PasskeySignUpContext &
  InvitationContext & {
    queue: JobQueue;
    /** Which languages the account can have (ADR-0016 §1). */
    flags?: Flags;
  };

/** A field of the new account of someone accepting an invitation. */
export type InvitationSignUpField = 'name' | 'language' | 'terms';

/**
 * The new account's fields (CODE-12): its holder's name, their language, which with the
 * household's country becomes their culture (ADR-0016 §2), and, where the instance has terms, that
 * they accept them, as the founding head does; an instance without terms asks nothing (ADR-0010
 * §1, clarification of 2026-10-09).
 */
const fields = ({ terms, flags }: Pick<InvitationSignUpContext, 'terms' | 'flags'>) => {
  const own = { name: nameField, language: v.picklist(offeredLanguages(flags)) };
  return terms ? v.object({ ...own, terms: v.literal(true) }) : v.object(own);
};

const isField = (key: unknown): key is InvitationSignUpField =>
  key === 'name' || key === 'language' || key === 'terms';

/** The new account's name and language, or the fields that aren't valid. */
function parsedFields(context: Pick<InvitationSignUpContext, 'terms' | 'flags'>, input: unknown) {
  const parsed = v.safeParse(fields(context), input);
  if (parsed.success) return { ok: true as const, ...parsed.output };
  const keys = parsed.issues.map(({ path }) => path?.[0]?.key).filter(isField);
  return { ok: false as const, invalid: [...new Set(keys)] };
}

type InvitationPasskeyOptionsResult =
  /** What the browser needs to make the passkey, and the cookie that keeps its challenge. */
  | { ok: true; options: unknown; cookies: Cookie[] }
  /** The sign-up link was used already, has expired, or never was one. */
  | { ok: false; error: 'expired' }
  /** The invitation no longer works: used, revoked, replaced or expired (ADR-0010 §5). */
  | { ok: false; error: 'invitation' }
  /** The fields that aren't valid, said before the device makes a passkey for nothing. */
  | { ok: false; error: 'invalid'; fields: InvitationSignUpField[] };

/**
 * Starts joining a household with a new account (ADR-0010 §1, §5): checks that the sign-up link of
 * `signUpToken` and the invitation of `invitationToken` still work and that the fields are valid,
 * then makes the challenge for the new account's passkey.
 */
export async function invitationPasskeyOptions(
  context: InvitationSignUpContext,
  signUpToken: string | undefined,
  invitationToken: string | undefined,
  input: unknown,
): Promise<InvitationPasskeyOptionsResult> {
  const email = await signUpLinkAddress(context, signUpToken);
  if (!email) return { ok: false, error: 'expired' };
  if (!(await openInvitation(context, invitationToken))) return { ok: false, error: 'invitation' };
  const parsed = parsedFields(context, input);
  if (!parsed.ok) return { ok: false, error: 'invalid', fields: parsed.invalid };
  return { ok: true, ...(await signUpPasskeyOptions(context, email)) };
}

type JoinWithPasskeyResult =
  /** Created, joined and signed in: with the household, and the recovery codes, shown this once. */
  | { ok: true; cookies: Cookie[]; householdId: string; recoveryCodes: string[] }
  /** The sign-up link no longer works, or its address has an account by now. */
  | { ok: false; error: 'expired' }
  /** The invitation no longer works. */
  | { ok: false; error: 'invitation' }
  | { ok: false; error: 'invalid'; fields: InvitationSignUpField[] }
  /** Not a passkey made for the challenge this browser was given, or the challenge expired. */
  | { ok: false; error: 'failed' };

/**
 * Creates the account from the sign-up link of `signUpToken` with the passkey the browser made for
 * the challenge of `invitationPasskeyOptions`, and accepts the invitation of `invitationToken` with
 * it, in one transaction (ADR-0010 §1, clarification: the account is created together with the
 * membership it accepts). The account keeps the version of the terms it accepted, and when, as the
 * founding head's does (clarification of 2026-10-09). If the invitation stops working meanwhile,
 * nothing is created.
 */
export async function joinWithPasskey(
  context: InvitationSignUpContext,
  signUpToken: string | undefined,
  invitationToken: string | undefined,
  headers: Headers,
  input: unknown,
  client: Client,
): Promise<JoinWithPasskeyResult> {
  const parsed = parsedFields(context, input);
  if (!parsed.ok) return { ok: false, error: 'invalid', fields: parsed.invalid };
  const invitation = await openInvitation(context, invitationToken);
  if (!invitation) return { ok: false, error: 'invitation' };
  const account = { name: parsed.name, culture: `${parsed.language}-${invitation.country}` };
  return joining(context, invitationToken, (accept) =>
    createAccountWithPasskey(context, signUpToken, headers, account, input, client, accept),
  );
}

/**
 * Accepts the invitation of `invitationToken` in the transaction in which `create` makes the account,
 * and says which household was joined, or that the invitation stopped working meanwhile.
 */
async function joining<Refused extends { ok: false }>(
  context: InvitationSignUpContext,
  invitationToken: string | undefined,
  create: (
    accept: (tx: Transaction, accountId: string) => Promise<void>,
  ) => Promise<{ ok: true; cookies: Cookie[]; recoveryCodes: string[] } | Refused>,
) {
  // Set by the callback below, which accepts the invitation in the account's transaction.
  const joined = { householdId: null as string | null, invitationGone: false };
  const created = await create(async (tx, accountId) => {
    const accepted = await acceptInvitation({ ...context, db: tx }, accountId, invitationToken, {
      created: true,
    });
    if (!accepted.ok) {
      joined.invitationGone = true;
      throw new NotCreated('expired');
    }
    joined.householdId = accepted.householdId;
  });
  if (!created.ok) {
    return joined.invitationGone ? ({ ok: false, error: 'invitation' } as const) : created;
  }
  if (!joined.householdId) throw new Error('Joined no household.');
  const { cookies, recoveryCodes } = created;
  return { ok: true, cookies, householdId: joined.householdId, recoveryCodes } as const;
}

type JoinWithPasswordResult =
  | Exclude<JoinWithPasskeyResult, { error: 'invalid' | 'failed' }>
  /** Too many tries with this sign-up link this hour (ADR-0017 §5, clarification). */
  | { ok: false; error: 'wait' }
  /** The fields that aren't valid, and why the password isn't, if it isn't (ADR-0010 §2). */
  | {
      ok: false;
      error: 'invalid';
      fields: InvitationSignUpField[];
      password: PasswordProblem | undefined;
    };

/**
 * The same with a password instead of a passkey (ADR-0010 §1): the account, its password and the
 * membership in one transaction. Whether both links work is known before the password is looked at,
 * so only someone who holds them has it checked and hashed.
 */
export async function joinWithPassword(
  context: InvitationSignUpContext & PasswordSignUpContext,
  signUpToken: string | undefined,
  invitationToken: string | undefined,
  input: { password?: unknown; [field: string]: unknown },
  client: Client,
): Promise<JoinWithPasswordResult> {
  if (!(await signUpLinkAddress(context, signUpToken))) return { ok: false, error: 'expired' };
  const invitation = await openInvitation(context, invitationToken);
  if (!invitation) return { ok: false, error: 'invitation' };
  const parsed = parsedFields(context, input);
  const password = typeof input.password === 'string' ? input.password : '';
  const length = passwordLengthProblem(password);
  if (!parsed.ok || length) {
    const fields = parsed.ok ? [] : parsed.invalid;
    return { ok: false, error: 'invalid', fields, password: length };
  }
  const account = { name: parsed.name, culture: `${parsed.language}-${invitation.country}` };
  const joined = await joining(context, invitationToken, (accept) =>
    createAccountWithPassword(context, signUpToken, account, password, client, accept),
  );
  return !joined.ok && joined.error === 'breached'
    ? { ok: false, error: 'invalid', fields: [], password: 'breached' }
    : joined;
}
