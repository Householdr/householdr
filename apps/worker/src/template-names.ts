import type { TemplateName } from '@householdr/application';
import { m } from './lib/paraglide/messages.js';
import { baseLocale } from './lib/paraglide/runtime.js';

/**
 * A catalogue task's name, which follows the reader until a head renames the task (ADR-0016 §6),
 * for pushes, e-mails (ADR-0014 §6) and the data export (ADR-0012 §6). Until accounts choose their
 * language, everyone reads the base language (ADR-0016 §1).
 */
export const templateName: TemplateName = (key) =>
  m[`template.${key}.name`]({}, { locale: baseLocale });
