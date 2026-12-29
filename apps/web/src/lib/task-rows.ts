import type { ResolvedPathname } from '$app/types';

/** A task as the list of tasks says it, in words. */
export interface TaskRow {
  id: string;
  name: string;
  /** How often it comes, or when a one-off can be done. */
  when: string;
  howLong: string;
  /** How due it is, counted from when it was last done (ADR-0004 §8). */
  due?: string | undefined;
  /** Whether there is more to say than this row does, for who can't change it. */
  more: boolean;
  /** Its page, for who may change it. */
  href?: ResolvedPathname | undefined;
}

/** The tasks of an area, or without one; without a `name` when they aren't grouped. */
export interface TaskGroup {
  id: string;
  name?: string | undefined;
  rows: readonly TaskRow[];
}
