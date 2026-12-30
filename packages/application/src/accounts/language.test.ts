import { describe, expect, it } from 'vitest';
import type { Flags } from '../ports';
import { cultureFor, languageFor, offeredLanguages } from './language';

const flags = (on: boolean, french = false): Flags => ({
  isOn: (flag) => (flag === 'choose-language' && on) || (flag === 'french' && french),
});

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

  it('is French only while its own flag is on too', () => {
    expect(cultureFor('fr-BE', flags(true, true))).toBe('fr-BE');
    expect(cultureFor('fr-BE', flags(true))).toBe('en-BE');
    expect(cultureFor('fr-BE', flags(false, true))).toBe('en-BE');
  });
});

describe('the languages someone can choose (ADR-0016 §1, §2)', () => {
  it('are the app’s, French only behind its own flag (CODE-20)', () => {
    expect(offeredLanguages(flags(true, true))).toEqual(['en', 'nl', 'fr']);
    expect(offeredLanguages(flags(true))).toEqual(['en', 'nl']);
  });

  it('are English only while no language can be chosen', () => {
    expect(offeredLanguages(flags(false, true))).toEqual(['en']);
    expect(offeredLanguages()).toEqual(['en']);
  });
});
