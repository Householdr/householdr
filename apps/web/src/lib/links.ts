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

/** Something to add, in the list that Add opens. */
export interface AddChoice extends DropDownLink {
  /** What the button says when this is the only choice, such as “Add an adult” for “An adult”. */
  alone?: string;
}

/** Someone whose initials stand beside their name. */
export interface Person {
  name: string;
  /** Whether it is the reader themselves, who stands out among others. */
  own?: boolean;
}
