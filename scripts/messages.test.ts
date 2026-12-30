import { describe, expect, it } from 'vitest';
import { checkMessages, repeatedKeys, type Catalogue } from './messages';

const en: Catalogue = {
  locale: 'en',
  messages: {
    $schema: 'https://inlang.com/schema/inlang-message-format',
    'app.name': 'Householdr',
    'plan.published.title': 'Your plan for the week of {week} is ready',
  },
};
const nl = (messages: Record<string, unknown>): Catalogue => ({ locale: 'nl', messages });
const notes = {
  'app.name': { note: 'The product name.' },
  'plan.published.title': { note: 'Title of the notification; {week} is a date.' },
};

describe('checkMessages (ADR-0016 §4)', () => {
  it('passes complete catalogues', () => {
    const complete = nl({
      'app.name': 'Householdr',
      'plan.published.title': 'Je plan voor de week van {week} staat klaar',
    });
    expect(checkMessages(en, [complete], notes)).toEqual({ problems: [], needsReview: [] });
  });

  it('finds a missing and an extra message', () => {
    const { problems } = checkMessages(en, [nl({ 'app.name': 'Householdr', extra: 'x' })], {
      ...notes,
    });
    expect(problems).toEqual([
      'nl has no "plan.published.title".',
      'nl has "extra", which en hasn\'t.',
    ]);
  });

  it('finds placeholders that differ', () => {
    const { problems } = checkMessages(
      en,
      [nl({ 'app.name': 'Householdr', 'plan.published.title': 'Je plan voor {weekStart}' })],
      notes,
    );
    expect(problems).toEqual([
      'nl "plan.published.title" has placeholders {weekStart}, en has {week}.',
    ]);
  });

  it('finds a straight apostrophe in any language, also in a message with variants', () => {
    const { problems } = checkMessages(
      { locale: 'en', messages: { ...en.messages, 'app.name': "Don't" } },
      [
        nl({
          'app.name': 'Doe’t niet',
          'plan.published.title': [{ match: { 'week=*': "Foto's van {week}" } }],
        }),
      ],
      notes,
    );
    expect(problems).toEqual([
      'en "app.name" has a straight apostrophe: use ’.',
      'nl "plan.published.title" has a straight apostrophe: use ’.',
    ]);
  });

  it('finds a space beside French punctuation that isn’t the narrow one', () => {
    const problems = (text: string) =>
      checkMessages(
        { locale: 'en', messages: { a: 'A: b' } },
        [{ locale: 'fr', messages: { a: text } }],
        { a: { note: 'A.' } },
      ).problems;
    const wrong = ['fr "a" needs a narrow no-break space (U+202F) beside : ; ! ? « or ».'];
    for (const text of [
      'Langue:',
      'Langue : fr',
      'Vrai\u00a0?',
      '« oui\u202f»',
      '«\u202foui »',
      '(oui):',
      '«\u202foui ».',
      'mot:…',
      'Oui «',
    ]) {
      expect(problems(text)).toEqual(wrong);
    }
    for (const text of [
      'Langue\u202f:',
      '«\u202foui\u202f».',
      'À 18:30, sur https://example.org',
    ]) {
      expect(problems(text)).toEqual([]);
    }
  });

  it('finds a plural form a language has and a message doesn’t', () => {
    const counted = (locale: string, forms: string[]): Catalogue => ({
      locale,
      messages: {
        'plan.points': [
          {
            declarations: ['input count', 'input who', 'local countPlural = count: plural'],
            selectors: ['who', 'countPlural'],
            match: Object.fromEntries(forms.map((form) => [form, '{count} {who}'])),
          },
        ],
      },
    });
    const note = { 'plan.points': { note: 'The points of a task.' } };
    const both = ['who=*, countPlural=one', 'who=*, countPlural=other'];
    const problems = (french: string[]) =>
      checkMessages(counted('en', both), [counted('nl', both), counted('fr', french)], note)
        .problems;
    // French also has a form for a million.
    expect(problems(both)).toEqual(['fr "plan.points" has no text for countPlural=many.']);
    expect(problems([...both, 'who=*, countPlural=many'])).toEqual([]);
    expect(problems(['who=*, countPlural=one', 'who=*, countPlural=*'])).toEqual([]);
  });

  it('wants a note for translators on every message', () => {
    const { problems } = checkMessages(en, [], { 'app.name': { note: 'The product name.' } });
    expect(problems).toEqual(['"plan.published.title" has no note for translators.']);
  });

  it('lists drafts that need review, and refuses unknown languages', () => {
    const report = checkMessages(en, [nl({ ...en.messages })], {
      ...notes,
      'app.name': { note: 'The product name.', needsReview: ['nl', 'fr'] },
    });
    expect(report.needsReview).toEqual([{ key: 'app.name', locale: 'nl' }]);
    expect(report.problems).toEqual([
      '"app.name" needs review in fr, which is not a maintained language.',
    ]);
  });
});

describe('repeatedKeys (ADR-0016 §4)', () => {
  it('finds each repeat of a key in an object, which JSON.parse would drop', () => {
    const text = '{ "home.title": "a", "app": "b", "home.title": "c", "home\\u002etitle": "d" }';
    expect(repeatedKeys(text)).toEqual([
      { key: 'home.title', line: 1 },
      { key: 'home.title', line: 1 },
    ]);
  });

  it('leaves alone a key of several objects, and a text that looks like one', () => {
    const notes = '{ "a": { "note": "x", "needsReview": ["nl", "nl"] }, "b": { "note": "x" } }';
    expect(repeatedKeys(notes)).toEqual([]);
    expect(repeatedKeys('{ "a": "b", "b": "say \\"a\\": {", "c": "a" }')).toEqual([]);
  });

  it('gives the line of one inside a note', () => {
    const notes =
      '{\n  "a": { "note": "x" },\n  "b": {\n    "note": "x",\n    "note": "y"\n  }\n}\n';
    expect(repeatedKeys(notes)).toEqual([{ key: 'note', line: 5 }]);
  });
});
