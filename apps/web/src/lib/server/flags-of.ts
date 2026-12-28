import type { FlagKey, Flags } from '@householdr/application';

/** The request's flags, evaluated once (ADR-0015 §3), as the use cases take them. */
export const flagsOf = ({ flags }: Pick<App.Locals, 'flags'>): Flags => ({
  isOn: (flag: FlagKey) => flags[flag],
});
