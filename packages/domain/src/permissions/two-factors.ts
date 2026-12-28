/** How an account can sign in, as far as two factors go (ADR-0010 §2–§3). */
export interface SignInMethods {
  /** At least one passkey. */
  passkey: boolean;
  password: boolean;
  /** Codes from an authenticator app, asked for after the password (ADR-0010 §2). */
  totp: boolean;
}

/**
 * Whether every way into the account takes two factors: with a password, TOTP is on; without one, a
 * passkey is enough (ADR-0037 §1). The powers of heads and guardians wait for this.
 */
export function hasTwoFactors({ passkey, password, totp }: SignInMethods): boolean {
  return password ? totp : passkey;
}

/** A code that stands beside something else: one from the app or a recovery code, or only the latter. */
export type CodeBeside = 'either' | 'recovery';

/**
 * Which code the account's password, or a link e-mailed to it, needs beside it to change how the
 * account signs in (ADR-0037 §1): one from the app or a recovery code with TOTP on, a recovery code
 * with only a passkey, and none for an account with just a password.
 */
export function codeBeside({ passkey, totp }: SignInMethods): CodeBeside | null {
  if (totp) return 'either';
  return passkey ? 'recovery' : null;
}

/**
 * Whether the account may turn TOTP off: with two factors `required`, as of a head or a guardian, it
 * needs a passkey then (ADR-0010 §3), and their powers wait until TOTP is on again if they have a
 * password (ADR-0037 §1). Anyone else may.
 */
export function mayTurnOffTotp(methods: SignInMethods, required: boolean): boolean {
  return !required || methods.passkey;
}

/**
 * Whether the account may remove a passkey, `left` being how it signs in once that passkey is gone:
 * with two factors `required`, as of a head or a guardian, it keeps a way in with two factors, so one
 * left with neither another passkey nor a password with TOTP is refused (ADR-0010 §3, clarification).
 * Anyone else may.
 */
export function mayRemovePasskey(left: SignInMethods, required: boolean): boolean {
  return !required || left.passkey || (left.password && left.totp);
}
