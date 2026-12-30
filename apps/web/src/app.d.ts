import type { TasksHere } from '#lib/kept-copy.js';
import type { ChangeType, FlagKey, Member } from '@householdr/application';
import type { Session } from '@householdr/auth';

declare global {
  namespace App {
    interface Locals {
      /** Every flag, evaluated once for this request (ADR-0015 §3). */
      flags: Record<FlagKey, boolean>;
      /** Who the request is signed in as, if anyone (ADR-0010 §6). */
      session: Session | null;
      /**
       * The household the request is about, and the member the signed-in account is in it, which
       * the guard checked (ADR-0017 §2); null on routes outside a household.
       */
      membership: { householdId: string; member: Member } | null;
    }
    interface PageData {
      /** Every flag, for the page's hooks (ADR-0015 §3). */
      flags: Record<FlagKey, boolean>;
      /** What a household's page shows that others change, and it follows while open (ADR-0019 §1). */
      live?: ChangeType[];
      /** Whether this browser keeps the reader's own tasks; null while that isn't released (ADR-0050). */
      tasksHere?: TasksHere | null;
      /** In how many milliseconds the household's day turns, for a page that shows another then. */
      nextDayIn?: number;
      /** Whether a household's pages have a menu (ADR-0011 §2, clarification). */
      menu?: boolean;
    }
    interface PageState {
      /** The step of signing in that this entry of the browser's history is at, and of which visit. */
      signIn?: { visit: number; step: 'email' | 'password' };
    }
  }
}

export {};
