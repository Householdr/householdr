import type { ResolvedPathname } from '$app/types';

/** A page above this one, by its own address. */
export interface Crumb {
  href: ResolvedPathname;
  text: string;
}

export interface DropDownLink {
  href: ResolvedPathname;
  text: string;
  /** At most a line about it. */
  detail?: string;
  /** One of `lib/icons`. */
  icon: string;
}
