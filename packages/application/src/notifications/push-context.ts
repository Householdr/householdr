import type { Database } from '@householdr/db';
import type { Clock, Flags } from '../ports';

/**
 * What delivering pushes needs: the database, the time, the flags, and whether the instance offers
 * push at all, which it doesn't without VAPID keys (ADR-0014 §7, clarification).
 */
export interface PushDeliveryContext {
  db: Database;
  clock: Clock;
  flags: Flags;
  pushOffered: boolean;
}
