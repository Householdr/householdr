// Turns a JUnit XML report into Markdown for a job's summary (ADR-0009 §9): a totals line, each
// failure with its file and message, and the accessibility violations end-to-end tests record as
// `axe` properties. Generic: it reads any JUnit file and knows nothing of the project. Run as
// `node report.ts <report.xml> <title>`; it appends to $GITHUB_STEP_SUMMARY.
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
    if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
    if (decimal) return String.fromCodePoint(Number(decimal));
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
const token =
  /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/?)([\w:-]+)([^>]*?)(\/?)>|([^<]+)/g;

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
      current = {
        file: attrs.file ?? attrs.classname ?? '',
        name: attrs.name ?? '',
        seconds: Number(attrs.time ?? 0),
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
  return time === undefined ? undefined : Number(time);
}

/** The longest failure text shown, in lines; the rest is in the job's log. */
const failureLines = 40;

/** A fenced block that no run of backticks in `text` can end early. */
function fenced(text: string) {
  const longest = Math.max(2, ...Array.from(text.matchAll(/`+/g), ([run]) => run.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}

const cell = (text: string) => text.replaceAll('|', '\\|').replaceAll('\n', ' ');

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
  const lines = [
    `### ${title}`,
    '',
    `${failed.length > 0 ? '❌' : '✅'} ${String(count('passed'))} passed, ${String(failed.length)} failed, ${String(count('skipped'))} skipped, in ${seconds.toFixed(1)} s`,
  ];
  if (failed.length > 0) lines.push('', '#### Failures');
  for (const test of failed) {
    const text = (test.failure ?? '').split('\n');
    const shown = text.slice(0, failureLines).join('\n');
    const more =
      text.length > failureLines
        ? `\n… ${String(text.length - failureLines)} more lines in the log`
        : '';
    lines.push(
      '',
      `<details><summary><code>${cell(test.file)}</code> › ${cell(test.name)}</summary>`,
      '',
      fenced(shown + more),
      '',
      '</details>',
    );
  }
  const axe = cases.flatMap((test) =>
    test.properties
      .filter((property) => property.name === 'axe')
      .map((property) => ({ test, value: property.value, found: violationsIn(property.value) })),
  );
  if (axe.length > 0) {
    lines.push(
      '',
      '#### Accessibility violations, by page',
      '',
      '| Page | State | Rule | Impact | Elements | Test |',
      '|---|---|---|---|---|---|',
    );
    for (const { test, value, found } of axe) {
      if (!found) {
        lines.push(`| | | ${cell(value)} | | | ${cell(test.name)} |`);
        continue;
      }
      for (const violation of found.violations) {
        const elements = violation.elements.map((element) => `\`${element}\``).join(', ');
        lines.push(
          `| \`${cell(found.page)}\` | ${cell(`${found.state}, ${found.colorScheme}`)} | ${cell(violation.rule)} | ${cell(violation.impact ?? '')} | ${cell(elements)} | ${cell(test.name)} |`,
        );
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

if (import.meta.main) {
  const [file, title] = process.argv.slice(2);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (!file || !title || !summary) {
    throw new Error('Run as `node report.ts <report.xml> <title>`, with GITHUB_STEP_SUMMARY set.');
  }
  // The tests may have failed before writing a report; their own step says why.
  const xml = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  const markdown = xml
    ? report(title, parseJUnit(xml), runTime(xml))
    : `### ${title}\n\nNo report at \`${file}\`: the tests ended before writing one.\n`;
  appendFileSync(summary, `${markdown}\n`);
}
