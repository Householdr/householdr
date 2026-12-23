import { describe, expect, it } from 'vitest';
import { newestOf, released, whatsNewEntries } from './whats-new';

describe('the entries of What’s new (ADR-0032)', () => {
  it('are newest first, numbered one by one from 1, on days that never go back', () => {
    expect(released.map(({ number }) => number)).toEqual(
      released.map((_, index) => released.length - index),
    );
    const dates = released.map(({ date }) => date);
    expect(dates).toEqual(dates.toSorted().toReversed());
    for (const date of dates) expect(Temporal.PlainDate.from(date).toString()).toBe(date);
  });

  it('are the released ones, unless a test gives its own', () => {
    expect(whatsNewEntries({ get: () => undefined })).toBe(released);
    const own = JSON.stringify([
      { number: 2, date: '2027-02-01', title: 'Second', text: 'Two.' },
      { number: 1, date: '2027-01-01', title: 'First', text: 'One.' },
    ]);
    const entries = whatsNewEntries({ get: () => own });
    expect(entries.map(({ title, text }) => [title(), text()])).toEqual([
      ['Second', 'Two.'],
      ['First', 'One.'],
    ]);
    expect(newestOf(entries)).toBe(2);
    expect(newestOf([])).toBe(0);
  });
});
