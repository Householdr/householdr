import { describe, expect, it } from 'vitest';
import type { Flags } from '../ports';
import { cultureFor, languageFor } from './language';

const flags = (on: boolean): Flags => ({ isOn: (flag) => on && flag === 'choose-language' });

describe('the language to write for an account in (ADR-0016 §1, §7)', () => {
  it('is the account’s own, with its country’s conventions', () => {
    expect(languageFor('nl-BE', flags(true))).toBe('nl');
    expect(cultureFor('nl-BE', flags(true))).toBe('nl-BE');
  });

  it('is English when the app doesn’t have it, still with its country’s conventions', () => {
    expect(cultureFor('de-AT', flags(true))).toBe('en-AT');
  });

  it('is English for everyone while the flag is off (CODE-20)', () => {
    expect(languageFor('nl-BE', flags(false))).toBe('en');
    expect(cultureFor('nl-BE', flags(false))).toBe('en-BE');
  });
});
