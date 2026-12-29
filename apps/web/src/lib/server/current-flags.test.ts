import type { FlagKey } from '@householdr/application';
import { expect, it, vi } from 'vitest';
import { currentFlags } from './current-flags';

// A request's flags are those of the household its address names (ADR-0015 §3).

vi.mock('@householdr/adapters', () => ({
  flagSource: () => ({
    isOn: (flag: FlagKey, household?: string) =>
      flag === 'child-approval' && household === 'ash-lane',
  }),
}));

const cookies = { get: () => undefined };

it('evaluates the flags for the household, and for everyone where there is none', () => {
  expect(currentFlags(cookies, 'ash-lane')['child-approval']).toBe(true);
  expect(currentFlags(cookies, 'elm-street')['child-approval']).toBe(false);
  expect(currentFlags(cookies, undefined)['child-approval']).toBe(false);
});
