// Turns a JUnit XML report into Markdown for a job's summary (ADR-0009 §9): a totals line, each
// failure with its file and message, and the accessibility violations end-to-end tests record as
// `axe` properties. Generic: it reads any JUnit file and knows nothing of the project. Run as
// `node report.ts <report.xml> <title>`; it appends to $GITHUB_STEP_SUMMARY.
//
// Everything in the file is untrusted: test names can carry a branch name or a pull request's
// title. So every piece of it is escaped for where it goes, and the summary is kept to half the
// 1 MiB GitHub accepts for a step, measured in bytes.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

/** One test, as a JUnit `testcase` says it ended. */
export interface TestCase {
  file: string;
  name: string;
  seconds: number;
  outcome: 'passed' | 'failed' | 'skipped';
  /** The failure's or error's message and text, for a failed test. */
  failure?: string;
  /** Its `property` elements, by name, in order. */
  properties: { name: string; value: string }[];
}

const entities: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const entity = /&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi;
const decode = (text: string) =>
  text.replace(entity, (match, hex?: string, decimal?: string, name?: string) => {
    const code = hex ? Number.parseInt(hex, 16) : decimal ? Number(decimal) : undefined;
    // Not a character: left as it is, rather than ending the report.
    if (code !== undefined) return code <= 0x10ffff ? String.fromCodePoint(code) : match;
    return (name && entities[name]) ?? match;
  });

const attribute = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const attributes = (text: string) =>
  Object.fromEntries(
    Array.from(text.matchAll(attribute), ([, name = '', double, single]) => [
      name,
      decode(double ?? single ?? ''),
    ]),
  );

// An element's start, end or self-closing tag, CDATA or text; comments and declarations are skipped.
// A quoted attribute value may hold a raw `>`.
const token =
  /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/?)([\w:-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g;

/** The test cases of a JUnit report, in the order it lists them. */
export function parseJUnit(xml: string): TestCase[] {
  const cases: TestCase[] = [];
  let current: TestCase | undefined;
  let inFailure = false;
  for (const [, cdata, closing, tag, rest = '', selfClosing, text] of xml.matchAll(token)) {
    if (!tag) {
      if (current && inFailure)
        current.failure = `${current.failure ?? ''}${cdata ?? decode(text ?? '')}`;
      continue;
    }
    if (closing) {
      if (tag === 'testcase' && current) {
        current.failure = current.failure?.trim();
        cases.push(current);
        current = undefined;
      }
      if (tag === 'failure' || tag === 'error') inFailure = false;
      continue;
    }
    const attrs = attributes(rest);
    if (tag === 'testcase') {
      const seconds = Number(attrs.time ?? 0);
      current = {
        file: attrs.file ?? attrs.classname ?? '',
        name: attrs.name ?? '',
        seconds: Number.isFinite(seconds) ? seconds : 0,
        outcome: 'passed',
        properties: [],
      };
      if (selfClosing) {
        cases.push(current);
        current = undefined;
      }
    } else if (current && tag === 'skipped') {
      current.outcome = 'skipped';
    } else if (current && (tag === 'failure' || tag === 'error')) {
      current.outcome = 'failed';
      current.failure = `${current.failure ?? ''}${attrs.message ?? ''}\n`;
      inFailure = !selfClosing;
    } else if (current && tag === 'property') {
      current.properties.push({ name: attrs.name ?? '', value: attrs.value ?? '' });
    }
  }
  return cases;
}

const testsuites = /<testsuites\b([^>]*)>/;

/**
 * How long the whole run took, as the report's `testsuites` element says, in seconds. Tests that
 * ran in parallel took less than their times added up.
 */
export function runTime(xml: string) {
  const time = attributes(testsuites.exec(xml)?.[1] ?? '').time;
  const seconds = Number(time);
  return time === undefined || !Number.isFinite(seconds) ? undefined : seconds;
}

/** The most of each shown; the rest is in the job's log. */
const most = {
  failures: 50,
  failureLines: 40,
  failureCharacters: 4_000,
  rows: 100,
  cell: 200,
  /** Of the whole summary, in UTF-8: escaping and wide characters make bytes of characters. */
  bytes: 512 * 1024,
};

/** Room kept for the headings and the lines that say what's left out, in bytes. */
const reserved = 4 * 1024;

/** A line break, as CommonMark ends a line: \n, \r or both. */
const lineBreak = /\s*[\r\n]\s*/g;

/** The first half of a character outside the Basic Multilingual Plane. */
const highSurrogate = /[\uD800-\uDBFF]/;

/** `text` cut to `length` characters, with an ellipsis if it was longer. */
function cut(text: string, length: number) {
  if (text.length <= length) return text;
  // Never between the two halves of a character.
  const end = highSurrogate.test(text.charAt(length - 1)) ? length - 1 : length;
  return `${text.slice(0, end)}…`;
}

/** `text` as literal text in raw HTML, such as a `<summary>`, on one line. */
const html = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll(lineBreak, ' ');

/**
 * `text` as literal text in Markdown, such as a table cell, on one line: every ASCII punctuation
 * character backslash-escaped, `|` and `<` included.
 */
const markdown = (text: string) =>
  text.replaceAll(lineBreak, ' ').replaceAll(/[!-/:-@[-`{-~]/g, (character) => `\\${character}`);

/** A table cell holding `text`, cut short and escaped. */
const cell = (text: string) => markdown(cut(text, most.cell));

/** A fenced block that no run of backticks in `text` can end early. */
function fenced(text: string) {
  const longest = Math.max(2, ...Array.from(text.matchAll(/`+/g), ([run]) => run.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}

/** `count` of `one`, or of `many` when that isn't 1. */
const counted = (count: number, one: string, many: string) =>
  `${String(count)} ${count === 1 ? one : many}`;

/** A failure's text, at most `most.failureLines` lines and `most.failureCharacters` long. */
function shortened(failure: string) {
  const lines = failure.split('\n');
  const shown = cut(lines.slice(0, most.failureLines).join('\n'), most.failureCharacters);
  const hidden = lines.length - shown.split('\n').length;
  return hidden > 0
    ? `${shown}\n… ${counted(hidden, 'more line', 'more lines')} in the log`
    : shown;
}

/** The line that says `more` items aren't listed. */
const andMore = (more: number, one: string, many: string) =>
  more > 0 ? ['', `… and ${counted(more, one, many)}, in the job's log.`] : [];

/** Accessibility violations an end-to-end test recorded, as its `axe` properties hold them. */
interface Violations {
  page: string;
  state: string;
  colorScheme: string;
  violations: { rule: string; impact: string | null; elements: string[] }[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const isViolation = (value: unknown): value is Violations['violations'][number] =>
  isRecord(value) &&
  typeof value.rule === 'string' &&
  (value.impact === null || typeof value.impact === 'string') &&
  Array.isArray(value.elements) &&
  value.elements.every((element) => typeof element === 'string');

/** The violations in an `axe` property, or undefined if it holds something else. */
function violationsIn(value: string): Violations | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (
    !isRecord(parsed) ||
    typeof parsed.page !== 'string' ||
    typeof parsed.state !== 'string' ||
    typeof parsed.colorScheme !== 'string' ||
    !Array.isArray(parsed.violations) ||
    !parsed.violations.every(isViolation)
  ) {
    return undefined;
  }
  return {
    page: parsed.page,
    state: parsed.state,
    colorScheme: parsed.colorScheme,
    violations: parsed.violations,
  };
}

/** The Markdown for `cases`, under the heading `title`, for a run that took `seconds`. */
export function report(
  title: string,
  cases: readonly TestCase[],
  seconds = cases.reduce((sum, test) => sum + test.seconds, 0),
) {
  const count = (outcome: TestCase['outcome']) =>
    cases.filter((test) => test.outcome === outcome).length;
  const failed = cases.filter((test) => test.outcome === 'failed');
  const passed = count('passed');
  // ✅ only when something passed and nothing failed: no tests at all is no success.
  const mark = failed.length > 0 ? '❌' : passed > 0 ? '✅' : '⚠️';
  const lines: string[] = [];
  let bytes = 0;
  /** Adds `block` unless it would take the summary over its budget; says whether it did. */
  const added = (block: string) => {
    const size = Buffer.byteLength(block) + 1;
    if (bytes + size > most.bytes - reserved) return false;
    bytes += size;
    lines.push(block);
    return true;
  };
  added(
    [
      `### ${markdown(title)}`,
      '',
      cases.length === 0
        ? `${mark} No tests ran: the report lists none.`
        : `${mark} ${String(passed)} passed, ${String(failed.length)} failed, ${String(count('skipped'))} skipped, in ${seconds.toFixed(1)} s`,
    ].join('\n'),
  );
  if (failed.length > 0) lines.push('', '#### Failures');
  let failuresShown = 0;
  for (const test of failed.slice(0, most.failures)) {
    const block = [
      '',
      `<details><summary><code>${html(cut(test.file, most.cell))}</code> › ${html(cut(test.name, most.cell))}</summary>`,
      '',
      fenced(shortened(test.failure ?? '')),
      '',
      '</details>',
    ].join('\n');
    if (!added(block)) break;
    failuresShown += 1;
  }
  lines.push(...andMore(failed.length - failuresShown, 'more failure', 'more failures'));
  const rows = cases
    .flatMap((test) =>
      test.properties
        .filter((property) => property.name === 'axe')
        .flatMap(({ value }) => {
          const found = violationsIn(value);
          if (!found) return [{ page: '', cells: ['', '', value, '', '', test.name] }];
          return found.violations.map((violation) => ({
            page: found.page,
            cells: [
              found.page,
              `${found.state}, ${found.colorScheme}`,
              violation.rule,
              violation.impact ?? '',
              violation.elements.join(', '),
              test.name,
            ],
          }));
        }),
    )
    .sort((a, b) => a.page.localeCompare(b.page));
  if (rows.length > 0) {
    lines.push(
      '',
      '#### Accessibility violations, by page',
      '',
      '| Page | State | Rule | Impact | Elements | Test |',
      '|---|---|---|---|---|---|',
    );
    let rowsShown = 0;
    for (const { cells } of rows.slice(0, most.rows)) {
      if (!added(`| ${cells.map(cell).join(' | ')} |`)) break;
      rowsShown += 1;
    }
    lines.push(...andMore(rows.length - rowsShown, 'more violation', 'more violations'));
  }
  return `${lines.join('\n')}\n`;
}

/**
 * The summary for the JUnit report at `file`, or a warning if there is none: the tests may have
 * ended before writing one, and their own step then says why.
 */
export function summarize(file: string, title: string) {
  const xml = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  if (xml?.trim()) return report(title, parseJUnit(xml), runTime(xml));
  const why = xml === undefined ? 'there is no report at' : 'the report is empty:';
  return `### ${markdown(title)}\n\n⚠️ No tests ran: ${why} ${markdown(file)}. The tests ended before writing results.\n`;
}

if (import.meta.main) {
  const [file, title] = process.argv.slice(2);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (!file || !title || !summary) {
    throw new Error('Run as `node report.ts <report.xml> <title>`, with GITHUB_STEP_SUMMARY set.');
  }
  appendFileSync(summary, `${summarize(file, title)}\n`);
}
