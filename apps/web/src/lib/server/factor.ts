import type { Factor, FactorChange, FactorFailure } from '@householdr/auth';
import { daysUntil } from './recovery-wait.js';

/**
 * The factor a change's form sends with it (ADR-0028 §3): the current password, with a code while
 * two-factor is on, or a passkey's answer to a challenge for that change. None of them ever comes
 * back into the page (ADR-0011 §6, clarification).
 */
export const factorOf = (form: FormData, request: Request, address: string): Factor => ({
  password: form.get('factor-password'),
  code: form.get('factor-code'),
  passkey: form.get('factor-passkey'),
  headers: request.headers,
  client: { address, userAgent: request.headers.get('user-agent') },
});

const failures: readonly string[] = [
  'recovery-wait',
  'factor',
  'incorrect',
  'incorrect-code',
  'last-code',
  'passkey',
  'wait',
] satisfies FactorFailure['error'][];

/** Whether a change was refused for its factor rather than for itself. */
export const factorFailed = (result: { ok: false; error: string }): result is FactorFailure =>
  failures.includes(result.error);

/**
 * What the page says about a change refused for its factor, and the status to say it with: which
 * change asks for one, why, and how many seconds to wait after repeated failures (ADR-0010 §2,
 * clarification). Asked for one that didn't come, the page asks for it.
 */
export function factorProblem<Change extends FactorChange>(
  change: Change,
  result: FactorFailure,
  now: Temporal.Instant,
) {
  if (result.error === 'wait') {
    const seconds = Math.ceil(result.until.since(now).total('seconds'));
    return { status: 429, data: { change, factor: result.error, seconds } };
  }
  if (result.error === 'recovery-wait') {
    const days = daysUntil(now, result.until);
    return { status: 403, data: { change, factor: result.error, days } };
  }
  const status = result.error === 'factor' ? 400 : 403;
  return { status, data: { change, factor: result.error } };
}
