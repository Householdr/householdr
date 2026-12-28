import type { Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { calendarFile } from '@householdr/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plannedHousehold } from '../plans/testing';
import { datesInFile, sentTitles, setDatesFromFile } from './dates-from-file';
import { editTask } from './edit-task';
import { taskToEdit } from './task-to-edit';

// A head takes a task's dates from a calendar file (ADR-0042 §1, §2), on a real database (TEST-11).
// Invented data (TEST-8). Today is Thursday 8 October 2026 in Brussels.

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

type Household = Awaited<ReturnType<typeof plannedHousehold>>;

/** The members a head's powers are refused to (ADR-0001 §2, ADR-0010 §3, ADR-0018 §4). */
const notHeads = (h: Household) => [
  { ...h.head.member, twoFactor: false },
  { ...h.head.member, role: 'adult' as const },
  { ...h.head.member, role: 'child' as const },
  { ...h.head.member, hasAccount: false },
];

const edited = async (h: Household, taskId: string) => {
  const result = await taskToEdit(h.head, { taskId });
  if (!result.ok) throw new Error(`No task: ${result.error}`);
  return result.task;
};

/** The dates of task `taskId`, as text; its rules and dates left out are gone. */
const datesOf = async (h: Household, taskId: string) => {
  const { schedule } = await edited(h, taskId);
  expect(schedule?.rules).toEqual([]);
  expect(schedule?.exceptionDates).toEqual([]);
  return schedule?.extraDates.map(String);
};

const file = (...entries: [start: string, title: string][]) =>
  [
    'BEGIN:VCALENDAR',
    ...entries.flatMap(([start, title]) => [
      ...['BEGIN:VEVENT', `DTSTART${start}`, `SUMMARY:${title}`, 'END:VEVENT'],
    ]),
    'END:VCALENDAR',
  ].join('\r\n');

describe('datesInFile (ADR-0042 §1, §2)', () => {
  it('gives the titles with their dates from today on, in the household’s time zone', async () => {
    const h = await plannedHousehold(db);
    const text = file([':20261007', 'PMD'], [':20261008', 'PMD'], [':20261012T230000Z', 'Papier']);
    const result = await datesInFile(h.head, new TextEncoder().encode(text));
    expect(result.ok && result.titles.map((t) => [t.title, ...t.dates.map(String)])).toEqual([
      ['PMD', '2026-10-08'],
      ['Papier', '2026-10-13'],
    ]);
  });

  it('reads the encodings calendars come in', async () => {
    const h = await plannedHousehold(db);
    const text = file([':20261012', 'Één café']);
    const utf16 = (bigEndian: boolean) => {
      const bytes = Buffer.from(`\ufeff${text}`, 'utf16le');
      return bigEndian ? bytes.swap16() : bytes;
    };
    const encoded = [
      Buffer.from(text),
      Buffer.from(`\ufeff${text}`),
      utf16(false),
      utf16(true),
      Buffer.from(text, 'latin1'),
    ];
    for (const bytes of encoded) {
      expect(await datesInFile(h.head, bytes)).toMatchObject({ titles: [{ title: 'Één café' }] });
    }
  });

  it('refuses a file that is too large before it reads it, and anything else than a calendar', async () => {
    const h = await plannedHousehold(db);
    const sized = (size: number) => Buffer.from(file([':20261012', 'PMD']).padEnd(size, '\n'));
    expect(await datesInFile(h.head, sized(calendarFile.bytes))).toMatchObject({ ok: true });
    expect(await datesInFile(h.head, sized(calendarFile.bytes + 1))).toEqual({
      ok: false,
      error: 'too-large',
    });
    for (const bytes of [Buffer.from([]), Buffer.from([0xff, 0xfe, 0]), Buffer.from('%PDF-1.7')]) {
      expect(await datesInFile(h.head, bytes)).toEqual({ ok: false, error: 'unreadable' });
    }
  });

  it('is for heads only (TEST-4)', async () => {
    const h = await plannedHousehold(db);
    for (const member of notHeads(h)) {
      expect(await datesInFile({ ...h.head, member }, Buffer.from(file()))).toEqual({
        ok: false,
        error: 'not-allowed',
      });
    }
  });
});

describe('sentTitles (ADR-0042 §1)', () => {
  it('takes back what the page sends along, and nothing else', () => {
    const titles = [{ name: 'PMD', dates: ['2026-10-12'] }];
    const sent = (value: unknown) => sentTitles(JSON.stringify(value));
    expect(sent(titles)).toEqual(titles);
    const many = (length: number) => Array.from({ length: length }).fill(titles[0]);
    expect(sent(many(calendarFile.entries))).toHaveLength(calendarFile.entries);
    const refused = [
      many(calendarFile.entries + 1),
      [{ name: 'x'.repeat(calendarFile.title + 1), dates: ['2026-10-12'] }],
      [{ name: 'PMD', dates: [] }],
      [{ name: 'PMD', dates: ['soon'] }],
      [{ name: { toString: 'PMD' }, dates: ['2026-10-12'] }],
      { titles },
      null,
    ];
    for (const value of refused) expect(sent(value)).toBeUndefined();
    for (const value of [undefined, '', '[', ' '.repeat(calendarFile.bytes + 1), titles]) {
      expect(sentTitles(value)).toBeUndefined();
    }
  });
});

describe('setDatesFromFile (ADR-0042 §1)', () => {
  it('replaces the task’s rules and dates, and leaves the rest of it as it is', async () => {
    const h = await plannedHousehold(db);
    const taskId = await h.task('Bins', 5, 'weekly', '2026-10-12');
    const before = await edited(h, taskId);
    const dates = ['2026-10-20', '2026-10-13', '2026-10-20'];
    const { version } = before;
    expect(await setDatesFromFile(h.head, { taskId, version, dates })).toEqual({ ok: true });
    expect(await datesOf(h, taskId)).toEqual(['2026-10-13', '2026-10-20']);
    const { name, duration, onMiss, window } = await edited(h, taskId);
    expect({ name, duration, onMiss, window }).toEqual({
      ...{ name: before.name, duration: before.duration },
      ...{ onMiss: before.onMiss, window: before.window },
    });

    // Another file next year replaces those, passed or not.
    const next = { taskId, version: version + 1, dates: ['2027-01-05'] };
    expect(await setDatesFromFile(h.head, next)).toEqual({ ok: true });
    expect(await datesOf(h, taskId)).toEqual(['2027-01-05']);
  });

  it('takes up to 120 dates, to which the editor can add none, but change them', async () => {
    const h = await plannedHousehold(db);
    const taskId = await h.task('Bins', 5, 'weekly', '2026-10-12');
    const { version } = await edited(h, taskId);
    const first = Temporal.PlainDate.from('2026-10-08');
    const days = (count: number) =>
      Array.from({ length: count }, (_, i) => first.add({ days: i }).toString());
    const tooMany = { ok: false, error: 'invalid', fields: ['extraDates'] };
    const set = (dates: string[]) => setDatesFromFile(h.head, { taskId, version, dates });
    expect(await set(days(121))).toEqual(tooMany);
    expect(await set(days(120))).toEqual({ ok: true });
    const byHand = (extraDates: string[]) =>
      editTask(h.head, {
        ...{ taskId, version: version + 1, name: 'Bins', duration: 5, onMiss: 'roll over' },
        ...{ frequency: 'advanced', rules: [], extraDates, exceptionDates: [] },
      });
    expect(await byHand(days(121))).toEqual(tooMany);
    expect(await byHand([...days(119), '2027-12-24'])).toEqual({ ok: true });
  });

  it('checks the dates again as ones typed by hand, but leaves out those that passed since', async () => {
    const h = await plannedHousehold(db);
    const taskId = await h.task('Bins', 5, 'weekly', '2026-10-12');
    const { version } = await edited(h, taskId);
    const set = (dates: unknown) => setDatesFromFile(h.head, { taskId, version, dates });
    const refused = { ok: false, error: 'invalid' };
    for (const dates of [
      ['2026-02-30'],
      ['soon'],
      ['2028-10-09'],
      'none',
      undefined,
      Array.from({ length: calendarFile.entries + 1 }).fill('2026-10-12'),
    ]) {
      expect(await set(dates)).toMatchObject({ ...refused, fields: ['extraDates'] });
    }
    for (const dates of [[], ['2026-10-07']]) {
      expect(await set(dates)).toMatchObject({ ...refused, fields: ['rules'] });
    }
    expect((await edited(h, taskId)).frequency).toBe('weekly');
    expect(await set(['2026-10-07', '2026-10-08'])).toEqual({ ok: true });
    expect(await datesOf(h, taskId)).toEqual(['2026-10-08']);
  });

  it('changes the tasks that share its dates too, unless it gets its own (ADR-0004 §1)', async () => {
    const h = await plannedHousehold(db);
    const out = await h.task('Bins out', 5, 'weekly', '2026-10-12');
    const back = await h.task('Bins in', 5, 'weekly', '2026-10-13');
    const shared = await editTask(h.head, {
      ...{ taskId: back, version: (await edited(h, back)).version, name: 'Bins in', duration: 5 },
      ...{ frequency: 'shared', sharedWith: out, onMiss: 'lapse' },
    });
    expect(shared).toEqual({ ok: true });
    const set = async (more: object) =>
      setDatesFromFile(h.head, { taskId: out, version: (await edited(h, out)).version, ...more });
    expect(await set({ dates: ['2026-10-20'] })).toEqual({ ok: true });
    expect(await datesOf(h, back)).toEqual(['2026-10-20']);
    expect(await set({ dates: ['2026-10-27'], ownDates: true })).toEqual({ ok: true });
    expect(await datesOf(h, back)).toEqual(['2026-10-20']);
    expect(await datesOf(h, out)).toEqual(['2026-10-27']);
  });

  it('refuses a task changed meanwhile, and gives it as it is now (ADR-0019 §5)', async () => {
    const h = await plannedHousehold(db);
    const taskId = await h.task('Bins', 5, 'weekly', '2026-10-12');
    const { version } = await edited(h, taskId);
    const set = (date: string) => setDatesFromFile(h.head, { taskId, version, dates: [date] });
    // At once, so only one of them can be from the version both saw (TEST-10).
    const results = await Promise.all([set('2026-10-20'), set('2026-10-21')]);
    expect(results.filter(({ ok }) => ok)).toHaveLength(1);
    expect(results.find(({ ok }) => !ok)).toMatchObject({
      error: 'conflict',
      current: { version: version + 1, frequency: 'advanced' },
    });
  });

  it('is for heads, and for their own household’s tasks (TEST-4)', async () => {
    const h = await plannedHousehold(db);
    const taskId = await h.task('Bins', 5, 'weekly', '2026-10-12');
    const { version } = await edited(h, taskId);
    const input = { taskId, version, dates: ['2026-10-20'] };
    for (const member of notHeads(h)) {
      expect(await setDatesFromFile({ ...h.head, member }, input)).toEqual({
        ok: false,
        error: 'not-allowed',
      });
    }
    const neighbour = await plannedHousehold(db);
    const notFound = { ok: false, error: 'not-found' };
    expect(await setDatesFromFile(neighbour.head, input)).toEqual(notFound);
    for (const id of [crypto.randomUUID(), 'a-bin', undefined]) {
      expect(await setDatesFromFile(h.head, { ...input, taskId: id })).toEqual(notFound);
    }
    expect((await edited(h, taskId)).frequency).toBe('weekly');
  });
});
