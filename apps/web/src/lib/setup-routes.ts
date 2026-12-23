import type { SetupStep } from '@householdr/domain';

/** The page of each step of setting up a household (ADR-0007 §2). */
export const setupRoutes = {
  2: '/households/[household]',
  3: '/households/[household]/tasks/catalogue',
  4: '/households/[household]/tasks',
  5: '/households/[household]/tasks/calendar',
  6: '/households/[household]/shares',
  7: '/households/[household]/start',
} as const satisfies Record<SetupStep, string>;
