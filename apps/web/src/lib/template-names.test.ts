import { catalogueAreas, templateKeys } from '@householdr/domain';
import { describe, expect, it } from 'vitest';
import { catalogueAreaName, templateDescription, templateName } from './template-names';

// The catalogue's words in every maintained language (ADR-0016 §6): a template's name follows
// the reader until someone renames the task.
describe('the catalogue’s names', () => {
  // Every language has them all: the typed maps and `pnpm messages:check` see to that, since a
  // language without its own words would fall back to the base one here.
  it('gives words for every template and area', () => {
    for (const key of templateKeys) {
      expect(templateName(key), key).not.toBe('');
      expect(templateDescription(key), key).not.toBe('');
    }
    for (const area of catalogueAreas) expect(catalogueAreaName(area), area).not.toBe('');
  });

  it('names a template in the reader’s language', () => {
    expect(templateName('clean-oven', { locale: 'en' })).toBe('Clean the oven');
    expect(templateName('clean-oven', { locale: 'nl' })).toBe('De oven poetsen');
    expect(catalogueAreaName('kitchen', { locale: 'nl' })).toBe('Keuken');
  });
});
