import { resolve } from '$app/paths';
import type { SetupStep } from '@householdr/domain';

/** The page of a step of setting up `household` (ADR-0007 §2). */
export function setupPath(step: SetupStep, household: string) {
  const params = { household };
  switch (step) {
    case 2:
      return resolve('/households/[household]', params);
    case 3:
      return resolve('/households/[household]/tasks/catalogue', params);
    case 4:
      return resolve('/households/[household]/tasks', params);
    case 5:
      return resolve('/households/[household]/tasks/calendar', params);
    case 6:
      return resolve('/households/[household]/shares', params);
    case 7:
      return resolve('/households/[household]/start', params);
  }
}
