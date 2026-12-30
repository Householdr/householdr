import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isTaskDuration, isTaskInterval } from './task';
import { readTaskList, taskList } from './task-list';

// A list is written by a stranger, so whatever is in it, reading it ends, in time, with an error or with
// tasks within the limits (ADR-0051 §6; TEST-1).

const piece = fc.oneof(
  fc.constantFrom(
    ...['"', '""', '"""', ';', ',', '\t', '\n', '\r\n', '\r', '- ', '1. ', '[ ] ', ' ', 'Task'],
    ...['Minutes', 'How often', 'Area', 'weekly', 'om de', '10', '1,5 uur', '\u202e', '\ud800'],
  ),
  fc.string({ unit: 'binary' }),
  fc.string(),
);
const broken = fc.array(piece, { maxLength: 200 }).map((pieces) => pieces.join(''));

describe('reading any text (ADR-0051 §6)', () => {
  it('gives tasks within the limits, on one line and without invisible characters', async () => {
    await fc.assert(
      fc.property(broken, (text) => {
        const result = readTaskList(text);
        if (!result.ok) return;
        expect(result.tasks.length).toBeGreaterThan(0);
        expect(result.tasks.length).toBeLessThanOrEqual(taskList.tasks);
        for (const { name, area, repeat, minutes, problem } of result.tasks) {
          expect(name).not.toMatch(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u);
          if (!problem) {
            expect(name.trim()).toBe(name);
            expect(name.length).toBeGreaterThan(0);
            expect(name.length).toBeLessThanOrEqual(taskList.name);
            expect((area ?? '').length).toBeLessThanOrEqual(taskList.area);
          }
          if (minutes && 'read' in minutes) expect(isTaskDuration(minutes.read)).toBe(true);
          if (repeat && 'read' in repeat && typeof repeat.read === 'object') {
            expect(isTaskInterval(repeat.read)).toBe(true);
          }
        }
      }),
    );
  });

  it('gives back the names a spreadsheet wrote in quotes', async () => {
    const name = fc
      .string({ unit: 'grapheme-ascii', minLength: 1, maxLength: 90 })
      .map((value) => `x${value}x`.replace(/ {2,}/g, ' '));
    await fc.assert(
      fc.property(fc.array(name, { minLength: 1, maxLength: 30 }), (list) => {
        const rows = list.map((each) => `"${each.replaceAll('"', '""')}";10`);
        const result = readTaskList(['Task;Minutes', ...rows].join('\r\n'));
        expect(result.ok && result.tasks.map((task) => task.name)).toEqual(list);
      }),
    );
  });

  it('leaves names with commas whole beside a line that says more', async () => {
    const word = fc.constantFrom('sink', 'stove', 'inside and out', 'room 2', 'Kitchen: hall');
    const name = fc.array(word, { minLength: 1, maxLength: 6 }).map((words) => words.join(', '));
    await fc.assert(
      fc.property(fc.array(name, { maxLength: 20 }), fc.nat(20), (list, at) => {
        const lines = list.toSpliced(at, 0, 'Feed the cat, daily, 5 min');
        const result = readTaskList(lines.join('\n'));
        expect(result.ok && result.tasks).toMatchObject(
          lines.map((line) =>
            line.startsWith('Feed')
              ? { name: 'Feed the cat', repeat: { read: 'daily' }, minutes: { read: 5 } }
              : { name: line, repeat: undefined, minutes: undefined },
          ),
        );
      }),
    );
  });

  it.each([
    ['quotes that never close', '";'.repeat(50_000)],
    ['doubled quotes', `"${'""'.repeat(49_999)}`],
    ['a quote in every cell', '"a'.repeat(50_000)],
    ['spaces', ' '.repeat(100_000)],
    ['tabs', '\t'.repeat(99_999)],
    ['marks', '- '.repeat(50_000)],
    ['a long line', `x${' '.repeat(99_000)}x`],
    ['short lines', 'a\n'.repeat(50_000)],
    ...['\t', ';', ','].map((separator): [string, string] => [
      `short lines and one with many ${JSON.stringify(separator)}`,
      `${'a\n'.repeat(25_000)}${separator.repeat(49_000)}x`,
    ]),
    ['as many lines and columns as fit', `${';'.repeat(980)}1\n`.repeat(100)],
    ['parts that can be read', `a${',5 min'.repeat(16_000)}`],
    ['as many lines and parts as fit', `a${',daily;5'.repeat(120)}\n`.repeat(100)],
    ['accents of two kinds', `a${'\u0301\u0323'.repeat(49_000)}`],
    ['one accent, then another', `a${'\u0301'.repeat(49_000)}${'\u0323'.repeat(49_000)}`],
  ])(
    'is done in time with nothing but %s',
    (_, text) => {
      // Whatever it says: the test's time limit is what counts.
      expect(readTaskList(text)).toBeDefined();
    },
    1000,
  );
});
