import { catalogueAreas, templateKeys } from '@householdr/domain';
import { describe, expect, it } from 'vitest';
import { locales } from '#lib/paraglide/runtime.js';
import { catalogueAreaName, templateDescription, templateName } from './template-names';

// The catalogue's words in every maintained language (ADR-0016 §6): a template's name follows
// the reader until someone renames the task.
describe('the catalogue’s names', () => {
  it('names every template and area in every language', () => {
    for (const locale of locales) {
      for (const key of templateKeys) {
        expect(templateName(key, { locale }), `${key} ${locale}`).not.toBe('');
        expect(templateDescription(key, { locale }), `${key} ${locale}`).not.toBe('');
      }
      for (const area of catalogueAreas) {
        expect(catalogueAreaName(area, { locale }), `${area} ${locale}`).not.toBe('');
      }
    }
  });

  it('names a template in the reader’s language', () => {
    expect(templateName('clean-oven', { locale: 'en' })).toBe('Clean the oven');
    expect(templateName('clean-oven', { locale: 'nl' })).toBe('De oven poetsen');
    expect(catalogueAreaName('kitchen', { locale: 'nl' })).toBe('Keuken');
  });
});
