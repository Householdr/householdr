import { describe, expect, it } from 'vitest';
import { cultureCountries, partsOf } from './culture';

describe('a culture (ADR-0008 §6, ADR-0016 §1)', () => {
  it('is a language of the app and a country', () => {
    expect(partsOf('nl-BE')).toEqual({ language: 'nl', country: 'BE' });
    expect(partsOf('en-GB')).toEqual({ language: 'en', country: 'GB' });
  });

  it('keeps its country when the app doesn’t have its language', () => {
    expect(partsOf('de-BE')).toEqual({ language: null, country: 'BE' });
  });

  it('is never anything else', () => {
    expect(() => partsOf('nl')).toThrow('nl is not a culture');
  });

  it('can have any country, each once, and each with a name', () => {
    expect(cultureCountries).toHaveLength(249);
    expect(new Set(cultureCountries).size).toBe(249);
    const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
    expect(cultureCountries.filter((code) => names.of(code) === undefined)).toEqual([]);
  });
});
