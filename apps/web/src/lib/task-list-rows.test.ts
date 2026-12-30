import { readTaskList } from '@householdr/domain';
import { describe, expect, it } from 'vitest';
import { listedRows, sentRows } from './task-list-rows';

// The rows of a list to check, as read and as sent back (ADR-0051 §1, §3).

const tasksOf = (text: string) => {
  const result = readTaskList(text);
  if (!result.ok) throw new Error(result.error);
  return result.tasks;
};
const list = 'Task;How often;Minutes\nMop;every 10 days;20\nOven;when needed;long\nSink;;\n;;5';

/** A form with `fields`. */
const form = (picked: string[], fields: Record<string, string>, seen: string[] = []) => ({
  picked,
  seen,
  field: (name: string) => fields[name] ?? '',
});

describe('listedRows (ADR-0051 §3)', () => {
  it('has what was read, leaves empty what can’t be, and fills in what isn’t there', () => {
    expect(listedRows(tasksOf(list))).toMatchObject([
      { repeat: '10 days', own: '10 days', minutes: '20', picked: true, filledIn: false },
      {
        repeat: '',
        minutes: '',
        said: { repeat: 'when needed', minutes: 'long' },
        picked: true,
        filledIn: false,
      },
      { repeat: 'weekly', minutes: '15', picked: true, filledIn: true },
      { problem: 'no-name', picked: false, filledIn: false },
    ]);
  });

  it('starts a task that is there already unticked', () => {
    const [mop] = tasksOf('Mop');
    if (!mop) throw new Error('No task');
    const rows = listedRows([{ ...mop, known: 'household' }, { ...mop, known: 'list' }, mop]);
    expect(rows.map(({ picked }) => picked)).toEqual([false, false, true]);
  });

  it('keeps what was sent, but unticks what the household got since', () => {
    const { rows } = sentRows(
      form(['0', '2', '3'], { 'repeat-0': 'daily', 'minutes-0': '7', 'minutes-2': 'x' }),
    );
    expect(listedRows(tasksOf(list), rows, [2])).toMatchObject([
      { repeat: 'daily', minutes: '7', picked: true, own: '10 days' },
      { repeat: '', minutes: '', picked: false },
      { minutes: 'x', picked: false },
      // It can't be added, whatever is sent.
      { picked: false },
    ]);
  });
});

describe('sentRows (ADR-0051 §1)', () => {
  it('gives the ticked lines with their fields, and those said to be there', () => {
    const fields = { 'repeat-1': 'weekly', 'minutes-1': ' 15 ', 'repeat-4': 'daily' };
    expect(sentRows(form(['1', '4'], fields, ['4'])).input).toEqual({
      lines: [
        { line: 1, repeat: 'weekly', minutes: 15 },
        // An empty field is no number of minutes a task can take.
        { line: 4, repeat: 'daily', minutes: 0 },
      ],
      seen: [4],
    });
  });

  it('takes no line that no form has', () => {
    const { input } = sentRows(form(['1', '1', 'x', '-1', '1e9', '99999'], {}, ['x']));
    expect(input).toEqual({ lines: [{ line: 1, repeat: '', minutes: 0 }], seen: [] });
  });
});
