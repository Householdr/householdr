import { describe, expect, it } from 'vitest';
import { withForcedFlags } from './forced-flags';

describe('withForcedFlags (ADR-0015 §10)', () => {
  const values = {
    'sign-in': false,
    'password-reset': false,
    onboarding: false,
    passkeys: false,
    'two-factor': false,
    walkthrough: false,
    'children-accounts': false,
    'child-approval': false,
    'offline-completions': false,
    'live-updates': true,
    'calendar-address': false,
    'access-keys': false,
    'choose-language': false,
    'do-ahead': false,
    'daily-overview': false,
    'choose-theme': false,
    'plan-settings': false,
    'push-notifications': true,
    'morning-email': true,
    reminders: true,
  };

  it('turns the flags a test names on or off, and leaves the rest', () => {
    expect(withForcedFlags(values, 'sign-in=on')).toEqual({ ...values, 'sign-in': true });
    expect(withForcedFlags({ ...values, 'sign-in': true }, 'sign-in=off')).toEqual(values);
    expect(withForcedFlags(values, undefined)).toEqual(values);
  });

  it('fails on a flag that isn’t in the registry, or a value that isn’t on or off', () => {
    expect(() => withForcedFlags(values, 'sign-up=on')).toThrow('No flag sign-up');
    expect(() => withForcedFlags(values, 'toString=on')).toThrow('No flag toString');
    expect(() => withForcedFlags(values, 'sign-in=yes')).toThrow('not yes');
  });
});
