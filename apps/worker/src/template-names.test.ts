import { expect, it } from 'vitest';
import { templateName } from './template-names';

it('says a catalogue task’s name in words, for the data export (ADR-0012 §6, ADR-0016 §6)', () => {
  expect(templateName('clean-oven')).toBe('Clean the oven');
  expect(templateName('vacuum')).toBe('Vacuum the floors');
});
