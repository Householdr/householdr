import { recoveryWait } from '@householdr/application';
import { authContext } from './auth.js';

/** Whole days until `until`, rounded up, so pages need no time zone. */
export const daysUntil = (now: Temporal.Instant, until: Temporal.Instant) =>
  Math.ceil(until.since(now).total('hours') / 24);

/**
 * In how many days the risky actions of the account signed in work again, after someone got back
 * into it with a recovery code, for its pages to say so; null when they work (ADR-0030 §2). The use
 * cases refuse them by themselves.
 */
export async function recoveryWaitDays({ session }: App.Locals): Promise<number | null> {
  if (!session) return null;
  const context = await authContext();
  const until = await recoveryWait(context, session.accountId);
  return until && daysUntil(context.clock.now(), until);
}
