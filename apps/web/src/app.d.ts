import type { ChangeType, FlagKey, Flags, Member } from '@householdr/application';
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
       * the guard checked (ADR-0017 §2), with the request's flags for what is done in it; null on
       * routes outside a household.
       */
      membership: { householdId: string; member: Member; flags: Flags } | null;
    }
    interface PageData {
      /** Every flag, for the page's hooks (ADR-0015 §3). */
      flags: Record<FlagKey, boolean>;
      /** What a household's page shows that others change, and it follows while open (ADR-0019 §1). */
      live?: ChangeType[];
      /** Whether a household's pages have a menu (ADR-0011 §2, clarification). */
      menu?: boolean;
    }
  }
}

export {};
