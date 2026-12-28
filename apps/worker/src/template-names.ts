import { languageFor, type Flags, type Language, type TemplateName } from '@householdr/application';
import { m } from './lib/paraglide/messages.js';

/**
 * A catalogue task's name, which follows the reader until a head renames the task (ADR-0016 §6),
 * for pushes and e-mails (ADR-0014 §6).
 */
export const templateName = (key: Parameters<TemplateName>[0], locale: Language) =>
  m[`template.${key}.name`]({}, { locale });

/** The same for the data export (ADR-0012 §6), whose reader has a culture. */
export const templateNames =
  (flags: Flags): TemplateName =>
  (key, culture) =>
    templateName(key, languageFor(culture, flags));
