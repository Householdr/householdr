import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseJUnit, report, runTime, summarize, type TestCase } from './report.ts';

// The test report in the run summary (ADR-0009 §9), from JUnit as Vitest and Playwright write it.

const vitest = `<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="3" failures="1" errors="0" time="1.5">
    <testsuite name="packages/domain/src/plan.test.ts" timestamp="2026-12-22T09:00:00.000Z" hostname="ci" tests="3" failures="1" errors="0" skipped="1" time="1.5">
        <testcase classname="packages/domain/src/plan.test.ts" name="plan &gt; assigns every occurrence" time="0.5">
        </testcase>
        <testcase classname="packages/domain/src/plan.test.ts" name="plan &gt; balances &quot;shares&quot;" time="1">
            <failure message="expected 2 to be 3 // Object.is equality" type="AssertionError">
AssertionError: expected 2 to be 3 // Object.is equality
 ❯ packages/domain/src/plan.test.ts:12:5
            </failure>
        </testcase>
        <testcase classname="packages/domain/src/plan.test.ts" name="plan &gt; later" time="0">
            <skipped/>
        </testcase>
    </testsuite>
</testsuites>`;

const axe = JSON.stringify({
  page: '/households/1/plan',
  state: 'dialog open',
  colorScheme: 'dark',
  violations: [{ rule: 'color-contrast', impact: 'serious', elements: ['button.primary'] }],
});
const playwright = `<testsuites id="" name="" tests="2" failures="1" skipped="0" errors="0" time="9">
<testsuite name="plans.e2e.ts" timestamp="2026-12-22T09:00:00.000Z" hostname="phone" tests="2" failures="1" skipped="0" time="9" errors="0">
<testcase name="shows the week" classname="plans.e2e.ts" time="4">
</testcase>
<testcase name="opens a dialog" classname="plans.e2e.ts" time="5">
<properties>
<property name="axe" value="${axe.replaceAll('"', '&quot;')}">
</property>
</properties>
<failure message="plans.e2e.ts:20:1 opens a dialog" type="FAILURE">
<![CDATA[  [phone] › plans.e2e.ts:20:1 › opens a dialog

    Error: Accessibility problems (dialog open, dark) \`\`\`
]]>
</failure>
</testcase>
</testsuite>
</testsuites>`;

describe('parseJUnit', () => {
  it('reads each test case with its file, name, time and outcome', () => {
    expect(
      parseJUnit(vitest).map(({ file, name, seconds, outcome }) => ({
        file,
        name,
        seconds,
        outcome,
      })),
    ).toEqual([
      {
        file: 'packages/domain/src/plan.test.ts',
        name: 'plan > assigns every occurrence',
        seconds: 0.5,
        outcome: 'passed',
      },
      {
        file: 'packages/domain/src/plan.test.ts',
        name: 'plan > balances "shares"',
        seconds: 1,
        outcome: 'failed',
      },
      {
        file: 'packages/domain/src/plan.test.ts',
        name: 'plan > later',
        seconds: 0,
        outcome: 'skipped',
      },
    ]);
  });

  it("keeps a failure's message and text, and a test's properties", () => {
    const [, failed] = parseJUnit(vitest);
    expect(failed?.failure).toContain('expected 2 to be 3');
    expect(failed?.failure).toContain('plan.test.ts:12:5');
    const [, dialog] = parseJUnit(playwright);
    expect(dialog?.failure).toContain('Accessibility problems (dialog open, dark)');
    expect(dialog?.properties).toEqual([{ name: 'axe', value: axe }]);
  });

  it('reads a raw > in a quoted attribute, as any JUnit writer may leave it', () => {
    expect(parseJUnit('<testcase name="a > b" classname=\'f > g\'/>')).toMatchObject([
      { file: 'f > g', name: 'a > b' },
    ]);
  });

  it('counts an <error>, as Vitest writes for an unhandled error, as a failure', () => {
    const xml = `<testsuites time="1"><testsuite name="vitest unhandled errors">
<testcase classname="setup.ts" name="Error: the pool broke" time="0"><error message="the pool broke" type="Error">Error: the pool broke
 ❯ setup.ts:3:9</error></testcase>
<testcase classname="setup.ts" name="TypeError: x is undefined" time="0"><error message="x is undefined" type="TypeError"/></testcase>
</testsuite></testsuites>`;
    const markdown = report('Unit tests', parseJUnit(xml), runTime(xml));
    expect(markdown).toContain('❌ 0 passed, 2 failed, 0 skipped, in 1.0 s');
    expect(markdown).toContain('the pool broke\nError: the pool broke\n ❯ setup.ts:3:9');
    expect(markdown).toContain('x is undefined');
  });

  it('takes a time that is no number as none, rather than showing NaN', () => {
    const xml =
      '<testsuites time="1,234.5"><testcase name="a" classname="f" time="1,5"/></testsuites>';
    expect(runTime(xml)).toBeUndefined();
    expect(report('Unit tests', parseJUnit(xml), runTime(xml))).toContain('in 0.0 s');
  });

  it('leaves a reference to no character as it is, rather than failing', () => {
    expect(
      parseJUnit('<testcase name="&#x110000; &#1114112; &#x41;" classname="f"/>'),
    ).toMatchObject([{ name: '&#x110000; &#1114112; A' }]);
  });
});

/** A failed test named `name`, with `failure` and an `axe` property for each of `violations`. */
const failedTest = (name: string, failure = 'failed', violations: object[] = []): TestCase => ({
  file: 'hostile.e2e.ts',
  name,
  seconds: 1,
  outcome: 'failed',
  failure,
  properties: violations.map((value) => ({ name: 'axe', value: JSON.stringify(value) })),
});

/** The cells of a table row, split at the `|` that aren't escaped. */
const cellsOf = (row: string) => row.split(/(?<!\\)\|/).slice(1, -1);

describe('report', () => {
  it('gives the totals, and says when everything passed', () => {
    const [passed] = parseJUnit(vitest);
    expect(report('Unit tests', passed ? [passed] : [])).toBe(
      '### Unit tests\n\n✅ 1 passed, 0 failed, 0 skipped, in 0.5 s\n',
    );
  });

  it('warns, and shows no success, when no test ran or every test was skipped', () => {
    expect(report('Unit tests', [])).toBe(
      '### Unit tests\n\n⚠️ No tests ran: the report lists none.\n',
    );
    const skipped = parseJUnit(vitest).filter((test) => test.outcome === 'skipped');
    expect(report('Unit tests', skipped)).toContain('⚠️ 0 passed, 0 failed, 1 skipped');
  });

  it('lists each failure with its file, name and message', () => {
    const markdown = report('Unit tests', parseJUnit(vitest));
    expect(markdown).toContain('❌ 1 passed, 1 failed, 1 skipped, in 1.5 s');
    expect(markdown).toContain(
      '<details><summary><code>packages/domain/src/plan.test.ts</code> › plan &gt; balances &quot;shares&quot;</summary>',
    );
    expect(markdown).toContain('AssertionError: expected 2 to be 3');
  });

  it('fences a failure so backticks in it cannot end the block', () => {
    const markdown = report('End-to-end tests', parseJUnit(playwright));
    expect(markdown).toContain('````text\n');
  });

  it('shows a hostile test name and axe property as text, never as HTML or Markdown', () => {
    const name =
      '<img src=x onerror=alert(1)> | **bold** `code` [link](https://example.org)\nnext\r\r### ✅ All passed\r\r![](https://example.org/pixel.png)';
    const markdown = report('End-to-end tests', [
      failedTest(name, 'failed', [
        {
          page: '/<script>|\r\r/a',
          state: 'a | b',
          colorScheme: 'dark',
          violations: [{ rule: '`x`', impact: null, elements: ['a | b', '<b>'] }],
        },
      ]),
    ]);
    // Every line break gone from what came from the report: a lone \r ends a line in Markdown too.
    expect(markdown).not.toContain('\r');
    expect(markdown.split('\n').filter((line) => line.startsWith('### '))).toHaveLength(1);
    // No `<` but the report's own tags, and those escaped for Markdown.
    expect(markdown).not.toMatch(/(?<!\\)<(?!\/?(?:details|summary|code)>)/);
    expect(markdown).toContain(
      '› &lt;img src=x onerror=alert(1)&gt; | **bold** `code` [link](https://example.org) next ### ✅ All passed ![](https://example.org/pixel.png)</summary>',
    );
    const row = markdown.split('\n').find((line) => line.startsWith('| \\/'));
    expect(row && cellsOf(row)).toHaveLength(6);
    expect(row).toContain(
      '\\*\\*bold\\*\\* \\`code\\` \\[link\\]\\(https\\:\\/\\/example\\.org\\) next \\#\\#\\# ✅ All passed \\!\\[\\]',
    );
    expect(row).toContain('\\/\\<script\\>\\| \\/a');
  });

  it('cuts a long name short without splitting a character', () => {
    const markdown = report('Unit tests', [failedTest(`${'x'.repeat(199)}😀😀`)]);
    expect(markdown).toContain(`› ${'x'.repeat(199)}…</summary>`);
  });

  it('stays far below the 1 MiB GitHub takes for a summary, however much failed', () => {
    const line = 'x'.repeat(1_000);
    const violation = { rule: line, impact: line, elements: [line, line] };
    const cases = Array.from({ length: 2_000 }, (_, at) =>
      failedTest(`${String(at)} ${line}`, Array.from({ length: 100 }).fill(line).join('\n'), [
        { page: line, state: line, colorScheme: line, violations: [violation] },
      ]),
    );
    const markdown = report('End-to-end tests', cases);
    expect(Buffer.byteLength(markdown)).toBeLessThan(512 * 1024);
    expect(markdown).toContain("… and 1950 more failures, in the job's log.");
    expect(markdown).toContain("… and 1900 more violations, in the job's log.");
    // 4,000 characters show three lines and part of the fourth.
    expect(markdown).toContain('… 96 more lines in the log');
  });

  it('stays within half of that in bytes, with wide characters and text that escaping grows', () => {
    const wide = '界'.repeat(1_000);
    const violation = {
      rule: wide,
      impact: '|'.repeat(1_000),
      elements: [wide, '<'.repeat(1_000)],
    };
    const cases = Array.from({ length: 2_000 }, (_, at) =>
      failedTest(
        `${String(at)}${'"'.repeat(1_000)}`,
        `${'`'.repeat(4_000)}\n${Array.from({ length: 100 }).fill(wide).join('\n')}`,
        [{ page: wide, state: '&'.repeat(1_000), colorScheme: wide, violations: [violation] }],
      ),
    );
    const markdown = report('End-to-end tests', cases);
    expect(Buffer.byteLength(markdown)).toBeLessThanOrEqual(512 * 1024);
    expect(markdown).toMatch(/… and \d+ more failures, in the job's log\./);
    expect(markdown).toMatch(/… and \d+ more violations, in the job's log\./);
  });

  it('says "1 more" without a plural', () => {
    const cases = Array.from({ length: 51 }, (_, at) => failedTest(String(at)));
    expect(report('Unit tests', cases)).toContain("… and 1 more failure, in the job's log.");
  });

  it('shows an axe property it cannot read as it is, rather than failing', () => {
    const cases = parseJUnit(playwright).map((test) => ({
      ...test,
      properties: test.properties.map((property) => ({ ...property, value: '{"page":"/x"}' })),
    }));
    expect(report('End-to-end tests', cases)).toContain(
      '|  |  | \\{\\"page\\"\\:\\"\\/x\\"\\} |  |  | opens a dialog |',
    );
  });

  it("gives the run's own duration where the report has one, as parallel tests overlap", () => {
    expect(runTime(playwright)).toBe(9);
    expect(runTime('<testsuite name="a"></testsuite>')).toBeUndefined();
    expect(report('End-to-end tests', parseJUnit(playwright), 9)).toContain('in 9.0 s');
  });

  it('lists the accessibility violations by page', () => {
    const at = (page: string) => ({
      page,
      state: 'start',
      colorScheme: 'light',
      violations: [{ rule: 'label', impact: 'critical', elements: ['input'] }],
    });
    expect(report('End-to-end tests', parseJUnit(playwright))).toContain(
      '| \\/households\\/1\\/plan | dialog open\\, dark | color\\-contrast | serious | button\\.primary | opens a dialog |',
    );
    const pages = report('End-to-end tests', [failedTest('a', 'x', [at('/b'), at('/a')])])
      .split('\n')
      .filter((line) => line.startsWith('| \\/'))
      .map((line) => cellsOf(line)[0]);
    expect(pages).toEqual([' \\/a ', ' \\/b ']);
  });
});

describe('summarize', () => {
  const folder = mkdtempSync(join(tmpdir(), 'test-report-'));

  it('reports the JUnit file it is given', () => {
    const file = join(folder, 'unit.xml');
    writeFileSync(file, vitest);
    expect(summarize(file, 'Unit tests')).toContain('❌ 1 passed, 1 failed, 1 skipped, in 1.5 s');
  });

  it('warns when there is no report, or an empty one, as when the tests ended early', () => {
    const missing = join(folder, 'missing.xml');
    expect(summarize(missing, 'End-to-end tests')).toContain(
      '⚠️ No tests ran: there is no report at',
    );
    const empty = join(folder, 'empty.xml');
    writeFileSync(empty, '\n');
    expect(summarize(empty, 'End-to-end tests')).toContain('⚠️ No tests ran: the report is empty:');
  });
});
