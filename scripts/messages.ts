/** One language's messages, by key (ADR-0016 §4). */
export interface Catalogue {
  locale: string;
  messages: Record<string, unknown>;
}

/** A note for translators per message, and the languages whose text is still a draft. */
export type Notes = Record<string, { note: string; needsReview?: string[] }>;

export interface MessagesReport {
  problems: string[];
  needsReview: { key: string; locale: string }[];
}

/** A message that depends on a value, as the message format has it. */
interface Variants {
  declarations?: string[];
  match: Record<string, string>;
}

/** Names the plural form of a value, such as `local countPlural = count: plural`. */
const pluralDeclaration = /^local (\w+) = \w+: plural$/;

const placeholder = /\{\s*([A-Za-z_]\w*)\s*\}/g;

function placeholders(value: unknown) {
  return [...new Set(Array.from(JSON.stringify(value).matchAll(placeholder), (match) => match[1]))]
    .sort()
    .join(', ');
}

/**
 * The plural forms of `locale` that a message with variants has no text for: Paraglide would show
 * the message's key there. Only a message that counts has any.
 */
function missingForms(locale: string, message: unknown) {
  if (!Array.isArray(message)) return [];
  const forms = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
  return (message as Variants[]).flatMap(({ declarations = [], match }) =>
    declarations.flatMap((declaration) => {
      const counted = pluralDeclaration.exec(declaration)?.[1];
      if (counted === undefined) return [];
      const has = (form: string) =>
        Object.keys(match).some((key) => key.split(', ').includes(`${counted}=${form}`));
      return has('*') ? [] : forms.filter((form) => !has(form)).map((form) => `${counted}=${form}`);
    }),
  );
}

function keys(catalogue: Catalogue) {
  return Object.keys(catalogue.messages).filter((key) => key !== '$schema');
}

const jsonToken = /"(?:[^"\\]|\\.)*"|[{}:]/g;

/**
 * Each key the JSON `text` repeats in the same object, with its line. `JSON.parse` keeps the last of
 * them, so a message would silently take the place of another (ADR-0016 §4).
 */
export function repeatedKeys(text: string): { key: string; line: number }[] {
  const repeated: { key: string; line: number }[] = [];
  const open: Set<string>[] = [];
  let last = { token: '', index: 0 };
  for (const { 0: token, index } of text.matchAll(jsonToken)) {
    if (token === '{') open.push(new Set());
    else if (token === '}') open.pop();
    else if (token === ':') {
      const key = JSON.parse(last.token) as string;
      const seen = open.at(-1);
      if (seen?.has(key)) {
        repeated.push({ key, line: text.slice(0, last.index).split('\n').length });
      }
      seen?.add(key);
    } else last = { token, index };
  }
  return repeated;
}

/**
 * French has a narrow no-break space (U+202F) before `: ; ! ? »` and after `«`: another space lets the
 * line break there. A time (18:30) and an address have none.
 */
const wrongFrenchSpace = /[ \u00a0][:;!?»]|[^\u202f][:;!?»](?=[\s.,)”…«{]|$)|«(?!\u202f)/u;

/** The texts of a message: itself, or those of its variants. */
const textsOf = (message: unknown) =>
  Array.isArray(message)
    ? (message as Variants[]).flatMap(({ match }) => Object.values(match))
    : [String(message)];

/**
 * Checks that every maintained language has every message of the base language, with the same
 * placeholders, that every message has a note for translators (ADR-0016 §3, §4), that none lacks a
 * plural form of its language, that none has a straight apostrophe, as the others have a curly one, and
 * that French has its narrow space beside punctuation.
 */
export function checkMessages(
  base: Catalogue,
  others: readonly Catalogue[],
  notes: Notes,
): MessagesReport {
  const problems: string[] = [];
  const baseKeys = keys(base);
  for (const other of others) {
    const otherKeys = new Set(keys(other));
    for (const key of baseKeys) {
      if (!otherKeys.has(key)) {
        problems.push(`${other.locale} has no "${key}".`);
      } else if (placeholders(base.messages[key]) !== placeholders(other.messages[key])) {
        problems.push(
          `${other.locale} "${key}" has placeholders {${placeholders(other.messages[key])}}, ` +
            `${base.locale} has {${placeholders(base.messages[key])}}.`,
        );
      }
    }
    for (const key of otherKeys) {
      if (!baseKeys.includes(key))
        problems.push(`${other.locale} has "${key}", which ${base.locale} hasn't.`);
    }
  }
  for (const { locale, messages } of [base, ...others]) {
    for (const [key, message] of Object.entries(messages)) {
      if (JSON.stringify(message).includes("'")) {
        problems.push(`${locale} "${key}" has a straight apostrophe: use ’.`);
      }
      if (locale === 'fr' && textsOf(message).some((text) => wrongFrenchSpace.test(text))) {
        problems.push(
          `${locale} "${key}" needs a narrow no-break space (U+202F) beside : ; ! ? « or ».`,
        );
      }
      for (const form of missingForms(locale, message)) {
        problems.push(`${locale} "${key}" has no text for ${form}.`);
      }
    }
  }
  const locales = new Set([base.locale, ...others.map((o) => o.locale)]);
  const needsReview: MessagesReport['needsReview'] = [];
  for (const key of baseKeys) {
    if (!notes[key]?.note) problems.push(`"${key}" has no note for translators.`);
  }
  for (const [key, entry] of Object.entries(notes)) {
    if (!baseKeys.includes(key)) problems.push(`The note for "${key}" has no message.`);
    for (const locale of entry.needsReview ?? []) {
      if (locales.has(locale)) needsReview.push({ key, locale });
      else problems.push(`"${key}" needs review in ${locale}, which is not a maintained language.`);
    }
  }
  return { problems, needsReview };
}
