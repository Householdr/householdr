import { ownHouseholdToCreate } from '@householdr/application';
import { authContext } from './auth.js';

/**
 * Whether a page links the account `account` to starting a household. Not for a child, whose page to
 * start one says no (ADR-0010 §1, clarification).
 */
export async function linksToStarting(account: string): Promise<boolean> {
  const starting = await ownHouseholdToCreate({ ...(await authContext()), account });
  return starting.ok || starting.error !== 'not-allowed';
}
