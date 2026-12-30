import { describe, expect, it } from 'vitest';
import { withForcedFlags } from './forced-flags';

describe('withForcedFlags (ADR-0015 §10)', () => {
  const values = {
    'children-accounts': false,
    'child-approval': false,
    'live-updates': true,
    'offline-tasks': false,
    'calendar-address': false,
    'access-keys': false,
    'allow-assistants': false,
    'choose-language': false,
    french: false,
    'task-list-import': false,
    insights: false,
    'operator-figures': false,
    'push-notifications': true,
    'morning-email': true,
    reminders: true,
  };

  it('turns the flags a test names on or off, and leaves the rest', () => {
    expect(withForcedFlags(values, 'reminders=off')).toEqual({ ...values, reminders: false });
    expect(withForcedFlags({ ...values, reminders: false }, 'reminders=on')).toEqual(values);
    expect(withForcedFlags(values, undefined)).toEqual(values);
  });

  it('fails on a flag that isn’t in the registry, or a value that isn’t on or off', () => {
    expect(() => withForcedFlags(values, 'sign-up=on')).toThrow('No flag sign-up');
    expect(() => withForcedFlags(values, 'toString=on')).toThrow('No flag toString');
    expect(() => withForcedFlags(values, 'reminders=yes')).toThrow('not yes');
  });
});
