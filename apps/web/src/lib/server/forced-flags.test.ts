import { describe, expect, it } from 'vitest';
import { withForcedFlags } from './forced-flags';

describe('withForcedFlags (ADR-0015 §10)', () => {
  const values = {
    'push-notifications': true,
    'morning-email': true,
    'plan-change-notifications': false,
    reminders: false,
    swaps: false,
    'profile-corrections': false,
    'profile-deletion': false,
    'head-proposals': false,
    'email-change': false,
    'former-households': false,
  };

  it('turns the flags a test names on or off, and leaves the rest', () => {
    expect(withForcedFlags(values, 'swaps=on')).toEqual({ ...values, swaps: true });
    expect(withForcedFlags({ ...values, swaps: true }, 'swaps=off')).toEqual(values);
    expect(withForcedFlags(values, undefined)).toEqual(values);
  });

  it('fails on a flag that isn’t in the registry, or a value that isn’t on or off', () => {
    expect(() => withForcedFlags(values, 'sign-up=on')).toThrow('No flag sign-up');
    expect(() => withForcedFlags(values, 'toString=on')).toThrow('No flag toString');
    expect(() => withForcedFlags(values, 'swaps=yes')).toThrow('not yes');
  });
});
