import { defaultFlags } from '@householdr/application';
import { expect, it } from 'vitest';
import { templateName, templateNames } from './template-names';

it('says a catalogue task’s name in words, in the reader’s language (ADR-0016 §6)', () => {
  expect(templateName('clean-oven', 'en')).toBe('Clean the oven');
  expect(templateName('clean-oven', 'nl')).toBe('De oven poetsen');
});

it('says it for the data export in the account’s language, behind its flag (ADR-0012 §6)', () => {
  const flags = { isOn: (flag: string) => flag === 'choose-language' };
  expect(templateNames(flags)('clean-oven', 'nl-BE')).toBe('De oven poetsen');
  expect(templateNames(defaultFlags)('clean-oven', 'nl-BE')).toBe('Clean the oven');
});
