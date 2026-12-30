import { frequencies, type Frequency } from '../schedules/frequency';
import type { Interval } from '../schedules/since-last-done';
import { isTaskDuration, isTaskInterval } from './task';

/** The limits of a list someone brings in (ADR-0051 §6). */
export const taskList = {
  /** Of a file; and of its text, in characters as a string counts them. */
  bytes: 100_000,
  tasks: 100,
  name: 100,
  area: 50,
} as const;

/** The columns that are looked at: any after these are left out. */
const mostColumns = 50;

/** How often a listed task is done: a simple frequency, or counted from when it was last done. */
export type ListedRepeat = Frequency | Interval;

/**
 * What a list gives for a task: what was read, the words that can't be read, or nothing, when the list
 * leaves it out (ADR-0051 §3).
 */
export type Listed<Value> = { read: Value } | { said: string } | undefined;

export interface ListedTask {
  /** Its name, as plain text on one line; longer than the limit when that is its `problem`. */
  name: string;
  /** The name of its area, if the list gives one. */
  area: string | undefined;
  repeat: Listed<ListedRepeat>;
  minutes: Listed<number>;
  /** Why it can't be added as it stands: only another list puts that right. */
  problem?: 'no-name' | 'long-name' | 'long-area' | 'more-cells';
}

export type TaskList =
  | {
      ok: true;
      /** In the order of the list. */
      tasks: ListedTask[];
      /** The columns that aren't used: their headings, and how many others there are without one. */
      leftOut: { headings: string[]; others: number };
    }
  /** It has no task, more than the limit, or isn't text. */
  | { ok: false; error: 'empty' | 'too-large' | 'too-many' | 'unreadable' };

/** The longest text of a cell that is read as a heading, how often or minutes. */
const longestValue = 60;
/** What is shown of a cell that can't be read. */
const longestSaid = 100;

/**
 * What nobody sees, but which can turn, hide or break up the text around it: control characters, marks
 * of direction, a space without width and a soft hyphen. Not the joiners, which emoji and some
 * languages need.
 */
const invisible = /[\p{Cc}\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060\u2066-\u2069\ufeff]/gu;

const space = /\s/g;
const spaces = / {2,}/g;

/** Anything that shows, which joiners and fillers by themselves don't. */
const visible = /[^\s\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u;

/** A cell as plain text on one line, empty when nothing in it shows. */
const plain = (cell: string) => {
  const text = cell.replace(space, ' ').replace(invisible, '').replace(spaces, ' ').trim();
  return visible.test(text) ? text : '';
};

const halfCharacter = /[\ud800-\udbff]$/;
/** The start of `text`, not ending halfway a character. */
const short = (text: string) => text.slice(0, longestSaid).replace(halfCharacter, '');

const accents = /\p{Mn}/gu;
const endMark = /[.:]$/;

/** Words to compare: without accents, curly apostrophes, capitals or punctuation at the end. */
const words = (text: string) =>
  plain(text)
    .normalize('NFD')
    .replace(accents, '')
    .replaceAll('’', "'")
    .toLowerCase()
    .replace(endMark, '')
    .trim();

/**
 * The mark a note puts in front of a line: a dash, a bullet, a number, a box. A tab after it only
 * belongs to it when the line has no other, as in a table it ends the first cell.
 */
const mark = /^[ \t]*(?:[-*+•‣▪◦●○·–—☐☑☒✓✔]|\d{1,3}[.)]|\[[ xX]?\])(?: +|\t(?=[^\t]*$))/;

/** `line` without the marks in front of it, such as "- [ ] ". */
function unmarked(line: string): string {
  const once = line.replace(mark, '');
  return once === line ? line : once.replace(mark, '');
}

/**
 * The cells of `text`, line by line, separated by `separator`, or whole lines without one. A cell in
 * quotes may hold the separator, a line break and, doubled, a quote; quotes that aren't around a whole
 * cell are part of its text.
 */
function rowsOf(text: string, separator?: string): string[][] {
  return split(text, (i) => text[i] === separator);
}

const digit = /\d/;

/**
 * The parts of `text`, line by line, between semicolons and commas, but not at a comma between two digits,
 * as "1,5 uur" is one and a half. Each after the first keeps the mark in front of it, so that together
 * they are the line again.
 */
function partsOf(text: string): string[][] {
  const separates = (i: number) =>
    text[i] === ';' ||
    (text[i] === ',' && !(digit.test(text[i - 1] ?? '') && digit.test(text[i + 1] ?? '')));
  return split(text, separates, true);
}

/** Splits `text` as `rowsOf` and `partsOf` say, where it `separates`, with the marks it does so at or not. */
function split(text: string, separates: (i: number) => boolean, marks = false): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let at = 0;
  const push = (cell: string) => {
    row.push(marks && row.length > 0 ? `${text[at - 1] ?? ''}${cell}` : cell);
  };
  const ends = (i: number) => i >= text.length || text[i] === '\n' || separates(i);
  /** Where the quoted cell that starts at `from` closes, or undefined if it doesn't end there. */
  const closing = (from: number) => {
    let i = from + 1;
    while (i < text.length) {
      if (text[i] !== '"') i++;
      else if (text[i + 1] === '"') i += 2;
      else return ends(i + 1) ? i : undefined;
    }
    return undefined;
  };
  while (at < text.length) {
    let end = text[at] === '"' ? closing(at) : undefined;
    if (end === undefined) {
      end = at;
      while (!ends(end)) end++;
      push(text.slice(at, end));
    } else {
      push(text.slice(at + 1, end).replaceAll('""', '"'));
      end++;
    }
    if (end < text.length && separates(end)) {
      at = end + 1;
      // An empty last cell.
      const last = at >= text.length || text[at] === '\n';
      if (!last) continue;
      push('');
      end = at;
    }
    rows.push(row);
    row = [];
    at = end + 1;
  }
  return rows.filter((cells) => cells.some((cell) => plain(cell) !== ''));
}

type Column = 'name' | 'repeat' | 'minutes' | 'area';

/**
 * The words a column can be headed by, in every language of the app (ADR-0051 §2). A word of one that
 * means something else in another is left out, such as “corvée”.
 */
const headings: Record<Column, readonly string[]> = {
  name: [
    ...['task', 'tasks', 'chore', 'chores', 'name', 'title', 'what', 'content', 'activity', 'job'],
    ...['to do', 'todo', 'task name', 'taak', 'taken', 'klus', 'klussen', 'klusje', 'klusjes'],
    ...['naam', 'titel', 'wat', 'activiteit', 'te doen', 'karwei', 'naam van de taak'],
    ...['tache', 'taches', 'nom', 'nom de la tache', 'nom des taches', 'titre', 'quoi', 'a faire'],
    ...['tache menagere', 'taches menageres', 'intitule', 'libelle', 'activite'],
  ],
  repeat: [
    ...['how often', 'frequency', 'repeat', 'repeats', 'recurrence', 'interval', 'schedule'],
    ...['date', 'when', 'hoe vaak', 'frequentie', 'herhaling', 'herhalen', 'herhaal', 'datum'],
    ...['wanneer', 'planning', 'periodicite', 'intervalle', 'quand', 'rythme'],
    ...['frequence', 'tous les combien', 'combien de fois'],
  ],
  minutes: [
    ...['minutes', 'minute', 'min', 'mins', 'duration', 'time', 'how long', 'length', 'hours'],
    ...['minuten', 'minuut', 'duur', 'tijd', 'tijdsduur', 'hoe lang', 'hoelang', 'uren', 'uur'],
    ...['time needed', 'duration minutes', 'duur minuten', 'tijd minuten'],
    ...['duree', 'duree estimee', 'temps', 'temps estime', 'temps necessaire', 'combien de temps'],
    ...[
      'duree minutes',
      'duree en minutes',
      'temps minutes',
      'temps en minutes',
      'nombre de minutes',
    ],
    ...['duree en heures', 'temps en heures', "nombre d'heures"],
  ],
  area: [
    ...['area', 'room', 'place', 'location', 'where', 'category', 'zone', 'ruimte', 'kamer'],
    ...['plaats', 'plek', 'locatie', 'waar', 'categorie', 'gebied'],
    // “Où” without its accent.
    ...['piece', 'lieu', 'endroit', 'emplacement', 'rubrique', 'categories', 'ou'],
  ],
};

const columnsByHeading = new Map(
  (Object.keys(headings) as Column[]).flatMap((column) =>
    headings[column].map((heading): [string, Column] => [heading, column]),
  ),
);

const headingMarks = /[_()[\]/-]+/g;
const beforeBracket = /^([^([]{1,40})[([]/;

/** A heading as the words to look up: "How_often", "Duur (min)" and "TASK" as they are meant. */
const headingWords = (cell: string) =>
  words(cell).replace(headingMarks, ' ').replace(spaces, ' ').trim();

/** Which column `cell` heads, if it is a heading: "Duur (uur)" by its first word if it has to. */
const columnOf = (cell: string): Column | undefined => {
  if (plain(cell).length > longestValue) return undefined;
  const heading = headingWords(cell);
  const inBrackets = beforeBracket.exec(words(cell))?.[1]?.trim();
  return columnsByHeading.get(heading) ?? columnsByHeading.get(inBrackets ?? '');
};

/** Where each column is, by its place in a row. */
type Places = Partial<Record<Column, number>>;

/** The columns that `row` names, if it is a header: one of the name, or two others at least. */
function headed(cells: readonly string[]): Places | undefined {
  const row = cells.slice(0, mostColumns);
  const places: Places = {};
  row.forEach((cell, i) => {
    const column = columnOf(cell);
    if (column) places[column] ??= i;
  });
  if (places.name !== undefined) return places;
  if (Object.keys(places).length < 2) return undefined;
  // The first heading we don't know is then what the task is.
  const other = row.findIndex((cell) => plain(cell) !== '' && columnOf(cell) === undefined);
  return other < 0 ? undefined : { ...places, name: other };
}

/**
 * Whether `cell` says how long a task takes without a heading that says so. From 6 hours it is as likely a
 * time of day, such as "19u".
 */
const saysHowLong = (cell: string) => (minutesOf(cell) ?? 6 * 60) < 6 * 60;

/**
 * The columns of copied cells without a header: the name first, and as how often and as minutes the
 * columns in which the most can be read so. What can't be read there is then said with its task.
 */
function guessed(rows: readonly string[][]): Places {
  const places: Places = { name: 0 };
  const most = { repeat: 0, minutes: 0 };
  const width = Math.max(0, ...rows.map((row) => row.length));
  for (let i = 1; i < Math.min(width, mostColumns); i++) {
    const cells = rows.map((row) => plain(row[i] ?? ''));
    const repeat = cells.filter((cell) => repeatOf(cell) !== undefined).length;
    const minutes = cells.some(saysHowLong)
      ? cells.filter((cell) => minutesOf(cell) !== undefined).length
      : 0;
    const column = minutes > repeat ? 'minutes' : 'repeat';
    const count = Math.max(repeat, minutes);
    if (count > most[column]) {
      most[column] = count;
      places[column] = i;
    }
  }
  return places;
}

interface Table {
  /** The rows with tasks. */
  rows: string[][];
  places: Places;
  /** The headings, if it has them. */
  header?: string[];
}

/** The table `rows` are, by their header if they have one. */
function tableOf(rows: string[][]): Table {
  const [first, ...rest] = rows;
  const places = first && headed(first);
  return places ? { rows: rest, places, header: first } : { rows, places: guessed(rows) };
}

/**
 * The lines of `text` without a header, each with what can be read in it as how often and as minutes
 * after a semicolon or comma, or undefined when that is nothing. All else stays in the name as it was
 * written: a comma is as often part of it (ADR-0051 §2).
 */
function partsTable(text: string): Table | undefined {
  const lines = partsOf(text);
  if (tooMany(lines)) return undefined;
  const rows = lines.map(([first = '', ...parts]) => {
    let repeat = '';
    let minutes = '';
    const name = parts.filter((part, i) => {
      // What it says, without the mark in front of it.
      const cell = plain(part.slice(1));
      if (cell === '') return false;
      if (i >= mostColumns - 1) return true;
      if (repeat === '' && repeatOf(cell) !== undefined) repeat = cell;
      else if (minutes === '' && saysHowLong(cell)) minutes = cell;
      else return true;
      return false;
    });
    return [`${first}${name.join('')}`, repeat, minutes];
  });
  const found = rows.some(([, repeat, minutes]) => repeat !== '' || minutes !== '');
  return found ? { rows, places: { name: 0, repeat: 1, minutes: 2 } } : undefined;
}

/** Whether `rows` are more than the tasks of a list and its header, before anything else is done with them. */
const tooMany = (rows: readonly string[][]) => rows.length > taskList.tasks + 1;

/**
 * The columns of `text`, or undefined when it has too many lines. A tab always separates them, as it
 * comes from cells that were copied. A semicolon or a comma does under a header (ADR-0051 §2).
 */
function tableIn(text: string): Table | undefined {
  if (text.includes('\t')) {
    const rows = rowsOf(text, '\t');
    return tooMany(rows) ? undefined : tableOf(rows);
  }
  for (const separator of [';', ',']) {
    const rows = rowsOf(text, separator);
    const [first = [], ...rest] = rows;
    if (tooMany(rows) || first.length < 2) continue;
    const places = headed(first);
    if (places) return { rows: rest, places, header: first };
  }
  // Has no fewer lines than any of the above, which can have cells of several.
  const rows = rowsOf(text);
  const whole = tooMany(rows) ? undefined : tableOf(rows);
  return whole?.header ? whole : (partsTable(text) ?? whole);
}

/** Small numbers in words, as they stand in front of days, weeks or months. */
const numbers = new Map([
  ...['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'].map(
    (word, i): [string, number] => [word, i + 1],
  ),
  ...['een', 'twee', 'drie', 'vier', 'vijf', 'zes', 'zeven', 'acht', 'negen', 'tien'].map(
    (word, i): [string, number] => [word, i + 1],
  ),
  // "Every other week", "om de andere week".
  ...['other', 'second', 'andere'].map((word): [string, number] => [word, 2]),
]);

/**
 * The same in French, which count only in front of French units: "onze" is "our" in Dutch. From two, as
 * “un” and “une” are read as “a” is.
 */
const frenchNumbers = new Map([
  ...['deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze'].map(
    (word, i): [string, number] => [word, i + 2],
  ),
  ['quinze', 15],
]);

type Unit = 'days' | 'weeks' | 'fortnights' | 'months' | 'quarters' | 'half-years' | 'years';
const frenchUnits = new Map<string, Unit>([
  ...['jour', 'jours'].map((word): [string, Unit] => [word, 'days']),
  ...['semaine', 'semaines', 'sem'].map((word): [string, Unit] => [word, 'weeks']),
  ['quinzaine', 'fortnights'],
  ['mois', 'months'],
  ...['trimestre', 'trimestres'].map((word): [string, Unit] => [word, 'quarters']),
  ...['semestre', 'semestres'].map((word): [string, Unit] => [word, 'half-years']),
  ...['an', 'ans', 'annee', 'annees'].map((word): [string, Unit] => [word, 'years']),
]);
const units = new Map<string, Unit>([
  ...frenchUnits,
  ...['day', 'days', 'dag', 'dagen'].map((word): [string, Unit] => [word, 'days']),
  ...['week', 'weeks', 'weken', 'wk'].map((word): [string, Unit] => [word, 'weeks']),
  ...['month', 'months', 'maand', 'maanden', 'mnd'].map((word): [string, Unit] => [word, 'months']),
  ...['quarter', 'quarters', 'kwartaal'].map((word): [string, Unit] => [word, 'quarters']),
  ...['year', 'years', 'jaar', 'jaren'].map((word): [string, Unit] => [word, 'years']),
]);

/** Units that are also first names: they need a number or a word such as “par” in front of them. */
const alsoNames = new Set(['sem', 'an', 'ans']);

/** How often in a single word, or in words that follow no pattern. */
const oneWord = new Map<string, [count: number, unit: Unit]>([
  ...[
    'daily',
    'dagelijks',
    'quotidien',
    'quotidienne',
    'quotidiennement',
    'journalier',
    'journaliere',
  ].map((word): [string, [number, Unit]] => [word, [1, 'days']]),
  ...['weekly', 'wekelijks', 'hebdomadaire', 'hebdo'].map((word): [string, [number, Unit]] => [
    word,
    [1, 'weeks'],
  ]),
  ...['biweekly', 'bi-weekly', 'fortnightly', 'every fortnight', 'tweewekelijks'].map(
    (word): [string, [number, Unit]] => [word, [2, 'weeks']],
  ),
  ...['monthly', 'maandelijks', 'mensuel', 'mensuelle', 'mensuellement'].map(
    (word): [string, [number, Unit]] => [word, [1, 'months']],
  ),
  ...['tweemaandelijks'].map((word): [string, [number, Unit]] => [word, [2, 'months']]),
  ...['quarterly', 'tri-monthly', 'driemaandelijks', 'trimestriel', 'trimestrielle'].map(
    (word): [string, [number, Unit]] => [word, [3, 'months']],
  ),
  ...[
    'half-yearly',
    'half yearly',
    'every half year',
    'halfjaarlijks',
    'elk half jaar',
    'semestriel',
    'semestrielle',
  ].map((word): [string, [number, Unit]] => [word, [6, 'months']]),
  ...[
    'yearly',
    'annually',
    'annual',
    'jaarlijks',
    'annuel',
    'annuelle',
    'annuellement',
    "une fois l'an",
    "1 fois l'an",
  ].map((word): [string, [number, Unit]] => [word, [1, 'years']]),
]);

/**
 * "every 2 weeks", "once a month", "1x per week", "om de 10 dagen", "elke maand", "3 weken",
 * "tous les 2 mois", "une fois la semaine".
 */
const pattern =
  /^(?:(?:once|one time|1 ?x|1 ?keer|een keer|eenmaal|eens|(?:une|1) ?fois(?: l[ae](?= ))?|1(?= (?:per|par|a|an) )) )?(?:(every|each|per|a|an|elke|elk|ieder|iedere|om de|in de|chaque|tous les|toutes les|par|un|une) )?(?:(\d{1,3}) ?|([a-z]{3,6}) )?([a-z]+)$/;

/** "Un jour sur deux", "une semaine sur 3": one of so many. */
const oneOutOf = /^(?:un|une|1) (jour|semaine|mois) sur (?:(\d{1,2})|([a-z]{3,6}))$/;

/** "Tous les 15 jours" is every two weeks in French, and "tous les huit jours" every week. */
const inJours = new Map([
  [8, 7],
  [15, 14],
]);

/** The simple frequency an interval is, if it is one. */
const simple = new Map<string, Frequency>([
  ['1 days', 'daily'],
  ['7 days', 'weekly'],
  ['14 days', 'biweekly'],
  ['1 weeks', 'weekly'],
  ['2 weeks', 'biweekly'],
  ['1 months', 'monthly'],
  ['3 months', 'tri-monthly'],
  ['12 months', 'yearly'],
]);

/** `count` of a unit as a simple frequency, or else counted from when it was last done. */
function repeating(count: number, unit: Unit): ListedRepeat | undefined {
  if (unit === 'fortnights') return repeating(count * 2, 'weeks');
  if (unit === 'half-years') return repeating(count * 6, 'months');
  if (unit === 'quarters') return repeating(count * 3, 'months');
  if (unit === 'years') return repeating(count * 12, 'months');
  const every: Interval = { count, unit };
  return simple.get(`${String(count)} ${unit}`) ?? (isTaskInterval(every) ? every : undefined);
}

const slash = / ?\/ ?/g;

/** How often `cell` says, in a language of the app, or undefined if it can't be read (ADR-0051 §2). */
function repeatOf(cell: string): ListedRepeat | undefined {
  if (cell.length > longestValue) return undefined;
  const said = words(cell).replace(slash, ' per ').replace(spaces, ' ');
  const known = oneWord.get(said);
  if (known) return repeating(...known);
  const [, one, ofDigits, ofWord] = oneOutOf.exec(said) ?? [];
  const [, each, digits = ofDigits, word = ofWord, last = one] = pattern.exec(said) ?? [];
  const unit = units.get(last ?? '');
  if (!unit) return undefined;
  // "Om de week" is every other week, while "om de 3 weken" is every 3.
  if (digits === undefined && word === undefined) {
    if (each === undefined && alsoNames.has(last ?? '')) return undefined;
    return repeating(each === 'om de' ? 2 : 1, unit);
  }
  const inFrench = frenchUnits.has(last ?? '') ? frenchNumbers.get(word ?? '') : undefined;
  const count = digits === undefined ? (numbers.get(word ?? '') ?? inFrench) : Number(digits);
  if (count === undefined) return undefined;
  return repeating((last === 'jours' && inJours.get(count)) || count, unit);
}

/** Minutes in words that follow no pattern. */
const minutesInWords = new Map([
  ...['half an hour', 'half hour', 'half uur', 'een half uur', 'halfuur', 'een halfuur'].map(
    (word): [string, number] => [word, 30],
  ),
  ...['quarter of an hour', 'a quarter of an hour', 'kwartier', 'een kwartier'].map(
    (word): [string, number] => [word, 15],
  ),
  ...['demi-heure', 'une demi-heure', 'demi heure', 'une demi heure', '1/2 heure'].map(
    (word): [string, number] => [word, 30],
  ),
  ...["quart d'heure", "un quart d'heure", "1/4 d'heure"].map((word): [string, number] => [
    word,
    15,
  ]),
  ...["trois quarts d'heure", "3 quarts d'heure", "3/4 d'heure"].map((word): [string, number] => [
    word,
    45,
  ]),
  ...['an hour', 'een uur', 'une heure'].map((word): [string, number] => [word, 60]),
  // “Et demi” is a common slip.
  ...['une heure', '1 heure', '1 h', '1h'].flatMap((hour): [string, number][] => [
    [`${hour} et demie`, 90],
    [`${hour} et demi`, 90],
    [`${hour} et quart`, 75],
  ]),
  ['deux heures', 120],
  ...['anderhalf uur', 'an hour and a half'].map((word): [string, number] => [word, 90]),
]);

/**
 * "20", "1,5 uur", "20 min". Of two decimals only quarters are read, and only after a comma: "1.30 uur"
 * can be an hour and a half as well as 78 minutes.
 */
const amount =
  /^(\d{1,4}(?:[.,]\d|,[27]5)?) ?(minutes|minute|mins|min|m|minuten|minuut|mn|hours|hour|hrs|hr|heures|heure|h|uren|uur|u)?$/;
/** "1 h 30", "1u30", "1 hour and 30 minutes", "1:30", and "01:30:00" as Excel writes a time. */
const hoursAndMinutes =
  /^(\d{1,2}) ?(?:hours|hour|hrs|hr|heures|heure|h|uren|uur|u) ?(?:and |en |et )?([0-5]?\d) ?(?:minutes|minute|mins|min|m|minuten|minuut|mn)?$/;
const inHoursUnit = /^[hu]/;
const clock = /^0?(\d):([0-5]\d)(?::00)?$/;

/**
 * The whole minutes `cell` says, or undefined if it can't be read as how long a task takes. A bare
 * number is in hours under a heading that says so (`inHours`).
 */
function minutesOf(cell: string, inHours = false): number | undefined {
  if (cell.length > longestValue) return undefined;
  const said = words(cell);
  const [, hours, minutes] = hoursAndMinutes.exec(said) ?? clock.exec(said) ?? [];
  const [, number, unit] = amount.exec(said) ?? [];
  let total = minutesInWords.get(said);
  if (hours !== undefined && minutes !== undefined) total = Number(hours) * 60 + Number(minutes);
  else if (number !== undefined) {
    const isHours = unit === undefined ? inHours : inHoursUnit.test(unit);
    const count = Number(number.replace(',', '.'));
    // A part of a minute is more likely part of an hour, without its word.
    if (isHours) total = Math.round(count * 60);
    else if (Number.isInteger(count)) total = count;
  }
  return total !== undefined && isTaskDuration(total) ? total : undefined;
}

/** What `cell` gives, as `read` has it: nothing, what was read, or its own words. */
function listed<Value>(cell: string, read: (cell: string) => Value | undefined): Listed<Value> {
  if (cell === '') return undefined;
  const value = read(cell);
  return value === undefined ? { said: short(cell) } : { read: value };
}

const lineBreak = /\r\n?|[\u2028\u2029\u0085\v\f]/g;
/** A line with nothing between its separators, as a spreadsheet writes its empty rows. */
const emptyLine = /^[;,\s]*$/;
const saysHours = /\b(?:hours?|uur|uren|heures?)\b/;

/**
 * The tasks of a list someone pasted or chose as a file (ADR-0051 §2, §3): a task on each line, with how
 * often, the minutes and the area if it has columns for them. It is a stranger's text, so everything in
 * it is plain text without invisible characters, and within the limits of `taskList` (§6).
 */
export function readTaskList(text: string): TaskList {
  if (text.length > taskList.bytes) return { ok: false, error: 'too-large' };
  // Text has none: it is another kind of file, such as a workbook.
  if (text.includes('\0')) return { ok: false, error: 'unreadable' };
  const lines = text
    .replace(lineBreak, '\n')
    .split('\n')
    .map((line) => (emptyLine.test(line) ? '' : unmarked(line)));
  const table = tableIn(lines.join('\n'));
  if (!table) return { ok: false, error: 'too-many' };
  const { rows, places, header } = table;
  if (rows.length === 0) return { ok: false, error: 'empty' };
  if (rows.length > taskList.tasks) return { ok: false, error: 'too-many' };
  const cellOf = (row: readonly string[], column: Column) => {
    const place = places[column];
    return place === undefined ? '' : plain(row[place] ?? '');
  };
  const inHours =
    header !== undefined &&
    places.minutes !== undefined &&
    saysHours.test(headingWords(header[places.minutes] ?? ''));
  const tasks = rows.map((row): ListedTask => {
    // A line that starts further in, as under a heading in a note, has its name there.
    const named = cellOf(row, 'name');
    const name = named === '' && !header ? plain(row.find((cell) => plain(cell)) ?? '') : named;
    const area = cellOf(row, 'area') || undefined;
    // Text with a separator in it moved what comes after it to another column.
    const moved = header && row.slice(header.length).some((cell) => plain(cell) !== '');
    const problem = moved ? 'more-cells' : problemOf(name, area);
    return {
      name,
      area,
      repeat: listed(cellOf(row, 'repeat'), repeatOf),
      minutes: listed(cellOf(row, 'minutes'), (cell) => minutesOf(cell, inHours)),
      ...(problem && { problem }),
    };
  });
  return { ok: true, tasks, leftOut: unused(rows, places, header) };
}

/** Why a task with this name and area can't be added, if so. */
function problemOf(name: string, area: string | undefined): ListedTask['problem'] {
  if (name === '') return 'no-name';
  if (name.length > taskList.name) return 'long-name';
  return area !== undefined && area.length > taskList.area ? 'long-area' : undefined;
}

/** The columns with something in them that aren't used. */
function unused(rows: readonly string[][], places: Places, header: string[] = []) {
  const used = new Set(Object.values(places));
  const filled = new Set<number>();
  for (const row of rows) {
    // Cells beyond the header are said with their own row.
    row.slice(0, header.length || undefined).forEach((cell, i) => {
      if (!used.has(i) && !filled.has(i) && plain(cell) !== '') filled.add(i);
    });
  }
  const headings = [...filled]
    .filter((i) => i < mostColumns)
    .sort((a, b) => a - b)
    .flatMap((i) => short(plain(header[i] ?? '')) || []);
  return { headings, others: filled.size - headings.length };
}

/** `repeat` as the value of a choice: a frequency, or such as `10 days`. */
export function repeatValue(repeat: ListedRepeat): string {
  return typeof repeat === 'string' ? repeat : `${String(repeat.count)} ${repeat.unit}`;
}

const intervalValue = /^(\d{1,3}) (days|weeks|months)$/;

/** What `repeatValue` wrote, or undefined for anything else. */
export function repeatFrom(value: string): ListedRepeat | undefined {
  const frequency = frequencies.find((each) => each === value);
  if (frequency) return frequency;
  const [, count, unit] = intervalValue.exec(value) ?? [];
  if (count === undefined || unit === undefined) return undefined;
  const every = { count: Number(count), unit: unit as Interval['unit'] };
  return isTaskInterval(every) ? every : undefined;
}
