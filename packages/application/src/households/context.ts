import type { Database } from '@householdr/db';
import type { Member } from '@householdr/domain';
import type { Clock, Flags } from '../ports';

// The contexts of use cases, in a module of their own so any use case's module can import them
// without importing another use case (CODE-27).

/** What use cases on households need: the database, and the flags for those that read one. */
export interface HouseholdsContext {
  db: Database;
  /** Without them, every flag is at its safe default (ADR-0015 §4). */
  flags?: Flags;
}

/**
 * What a use case in a household needs: the household, the member acting in it, and the time
 * (ADR-0023 §4).
 */
export interface HouseholdContext extends HouseholdsContext {
  clock: Clock;
  householdId: string;
  member: Member;
}
