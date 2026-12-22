import { describe, expect, it } from 'vitest';
import { parseJUnit, report, runTime } from './report.ts';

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
});

describe('report', () => {
  it('gives the totals, and says when everything passed', () => {
    const [passed] = parseJUnit(vitest);
    expect(report('Unit tests', passed ? [passed] : [])).toBe(
      '### Unit tests\n\n✅ 1 passed, 0 failed, 0 skipped, in 0.5 s\n',
    );
  });

  it('lists each failure with its file, name and message', () => {
    const markdown = report('Unit tests', parseJUnit(vitest));
    expect(markdown).toContain('❌ 1 passed, 1 failed, 1 skipped, in 1.5 s');
    expect(markdown).toContain(
      '<details><summary><code>packages/domain/src/plan.test.ts</code> › plan > balances "shares"</summary>',
    );
    expect(markdown).toContain('AssertionError: expected 2 to be 3');
  });

  it('fences a failure so backticks in it cannot end the block', () => {
    const markdown = report('End-to-end tests', parseJUnit(playwright));
    expect(markdown).toContain('````text\n');
  });

  it('shows an axe property it cannot read as it is, rather than failing', () => {
    const cases = parseJUnit(playwright).map((test) => ({
      ...test,
      properties: test.properties.map((property) => ({ ...property, value: '{"page":"/x"}' })),
    }));
    expect(report('End-to-end tests', cases)).toContain(
      '| | | {"page":"/x"} | | | opens a dialog |',
    );
  });

  it("gives the run's own duration where the report has one, as parallel tests overlap", () => {
    expect(runTime(playwright)).toBe(9);
    expect(runTime('<testsuite name="a"></testsuite>')).toBeUndefined();
    expect(report('End-to-end tests', parseJUnit(playwright), 9)).toContain('in 9.0 s');
  });

  it('lists the accessibility violations by page', () => {
    expect(report('End-to-end tests', parseJUnit(playwright))).toContain(
      '| `/households/1/plan` | dialog open, dark | color-contrast | serious | `button.primary` | opens a dialog |',
    );
  });
});
