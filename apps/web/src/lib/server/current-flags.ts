import { flagSource } from '@householdr/adapters';
import { flagValues, type FlagKey, type Flags } from '@householdr/application';
import type { Cookies } from '@sveltejs/kit';
import { testFlagsCookie, withForcedFlags } from './forced-flags';

/** The flags of a request, as `locals` has them, for the use cases that read them. */
export const flagsOf = ({ flags }: Pick<App.Locals, 'flags'>): Flags => ({
  isOn: (flag) => flags[flag],
});

let flags: Flags | undefined;

/**
 * Every flag as it is now, for the request with `cookies` (ADR-0015 §3). In the test build, a test
 * can force flags with a cookie (§10); a production build doesn't contain that code at all.
 */
export function currentFlags(cookies: Pick<Cookies, 'get'>): Record<FlagKey, boolean> {
  flags ??= flagSource();
  const values = flagValues(flags);
  return import.meta.env.MODE === 'test'
    ? withForcedFlags(values, cookies.get(testFlagsCookie))
    : values;
}
