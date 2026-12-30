import { catalogueAreas, templateKeys } from '@householdr/domain';
import { describe, expect, it } from 'vitest';
import {
  areaNameText,
  byName,
  catalogueAreaName,
  catalogueAreaNames,
  changedName,
  nameOf,
  namesOf,
  templateDescription,
  templateName,
} from './template-names';
import { locales } from '#lib/paraglide/runtime.js';
import { inLanguage } from './testing';

// The catalogue's words in every maintained language (ADR-0016 §6): a template's name follows
// the reader until someone renames the task.
describe('the catalogue’s names', () => {
  it('gives several names in the reader’s order', async () => {
    const tasks = [{ template: 'clean-oven' as const }, { name: 'Cook' }];
    expect(await inLanguage('en', () => Promise.resolve(namesOf(tasks)))).toEqual([
      'Clean the oven',
      'Cook',
    ]);
    expect(await inLanguage('nl', () => Promise.resolve(namesOf(tasks)))).toEqual([
      'Cook',
      'De oven poetsen',
    ]);
  });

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

  it('gives every area’s name in every language, whoever reads the page (ADR-0007 §6, clarification)', async () => {
    const names = await inLanguage('nl', () => Promise.resolve(catalogueAreaNames()));
    expect(Object.keys(names)).toEqual([...locales]);
    expect(names.en.kitchen).toBe('Kitchen');
    expect(names.nl.kitchen).toBe('Keuken');
    for (const locale of locales) expect(Object.keys(names[locale])).toEqual([...catalogueAreas]);
  });

  it('says a task’s or an area’s name in the reader’s language, or as typed', async () => {
    const names = () =>
      Promise.resolve([
        nameOf({ template: 'clean-oven' }),
        nameOf({ name: 'Ramen' }),
        areaNameText({ area: 'kitchen' }),
        areaNameText({ name: 'Zolder' }),
      ]);
    expect(await inLanguage('nl', names)).toEqual(['De oven poetsen', 'Ramen', 'Keuken', 'Zolder']);
    expect(await inLanguage('en', names)).toEqual(['Clean the oven', 'Ramen', 'Kitchen', 'Zolder']);
  });

  it('sorts by the words shown, in the reader’s language, then by id', async () => {
    const list = [
      { id: '2', name: 'Strijken' },
      { id: '3', name: 'Afwas' },
      { id: '1', name: 'Afwas' },
    ];
    const sorted = await inLanguage('nl', () => Promise.resolve(byName(list)));
    expect(sorted.map(({ id }) => id)).toEqual(['1', '3', '2']);
  });

  it('takes a name sent back as shown, trimmed, as no change, and any other as a new name', () => {
    const form = (fields: Record<string, string>) => {
      const body = new FormData();
      for (const [field, value] of Object.entries(fields)) body.set(field, value);
      return body;
    };
    const shown = form({ 'shown-name': 'Clean the oven' });
    expect(changedName(shown, ' Clean the oven ')).toBeUndefined();
    // Even a change of case is a new name.
    expect(changedName(shown, 'Clean the Oven')).toBe('Clean the Oven');
    expect(changedName(shown, '')).toBe('');
    // A form that showed no name sends any it has, an empty one too, which is refused.
    expect(changedName(form({}), 'Clean the oven')).toBe('Clean the oven');
    expect(changedName(form({ 'shown-name': '' }), '')).toBe('');
  });
});

it('has a name for every catalogue task that an e-mail shows whole, up to 50 characters (ADR-0017 §5)', () => {
  const long = locales.flatMap((locale) =>
    templateKeys.map((key) => templateName(key, { locale })).filter((name) => name.length > 50),
  );
  expect(long).toEqual([]);
});
