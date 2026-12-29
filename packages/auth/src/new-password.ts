import type { BreachCheck } from '@householdr/adapters';
import type { Logger } from '@householdr/application';
import { isCommonPassword } from './common-passwords';

/** Why a new password isn't taken (ADR-0010 §2). */
export type PasswordProblem = 'too-short' | 'too-long' | 'breached';

/**
 * Why a new password is too short or too long, if it is: at least 12 characters and at most 128
 * (ADR-0010 §2). Counted in UTF-16 units, as the form's limits, sign-in and the library count, so
 * they all agree. Checked before anything else, so a refused one costs nothing.
 */
export function passwordLengthProblem(password: string): 'too-short' | 'too-long' | undefined {
  if (password.length < 12) return 'too-short';
  if (password.length > 128) return 'too-long';
  return undefined;
}

/**
 * Whether a new password is among the most used ones, which is always checked, or in a known breach
 * (ADR-0010 §2, clarification), where that check is on. If the breaches can't be reached, the
 * password is accepted; the miss is logged with nothing about whose it is (§2, clarification).
 */
export async function passwordBreached(
  context: { checkBreach?: (password: string) => Promise<BreachCheck>; logger: Logger },
  password: string,
): Promise<boolean> {
  if (isCommonPassword(password)) return true;
  if (!context.checkBreach) return false;
  const breach = await context.checkBreach(password);
  if (breach === 'unknown') context.logger.warn('password.breach-check-missed');
  return breach === 'breached';
}
