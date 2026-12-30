import { describe, expect, it } from 'vitest';
import { figuresOver, type HouseholdFigures, type PlannedWork } from './figures';

// The figures over all households: none about a few of them, and none exact (ADR-0052 §3, §4).

const work = (of: Partial<PlannedWork> = {}): PlannedWork => ({
  template: 'vacuum',
  area: 'living-spaces',
  minutes: 30,
  done: true,
  byHand: false,
  ...of,
});
const household = (of: Partial<HouseholdFigures> = {}): HouseholdFigures => ({
  country: 'BE',
  active: true,
  stayed: true,
  weeks: 4,
  planned: [work(), work({ done: false, byHand: true })],
  tasks: [{ template: 'vacuum', minutes: 30 }],
  ...of,
});
const times = (count: number, of: Partial<HouseholdFigures> = {}) =>
  Array.from({ length: count }, () => household(of));

const nothing = {
  active: null,
  stayed: null,
  done: null,
  byHand: null,
  countries: [{ country: null, active: null, done: null, minutesPerWeek: null }],
  tasks: [],
  areas: [],
};

describe('the minimum of 10 households', () => {
  it('leaves every figure out below it, the same for nine as for none', () => {
    expect(figuresOver([])).toEqual(nothing);
    expect(figuresOver(times(9))).toEqual(nothing);
  });

  it('shows every figure from 10 on', () => {
    const shown = {
      active: 10,
      stayed: 'over 90',
      done: 50,
      byHand: 50,
      countries: [
        { country: 'BE', active: 10, done: 50, minutesPerWeek: 15 },
        { country: null, active: null, done: null, minutesPerWeek: null },
      ],
      tasks: [
        { template: 'vacuum', households: 'over 90', minutes: 30, timesInFourWeeks: 2, done: 50 },
      ],
      areas: [{ area: 'living-spaces', minutesPerWeek: 15, done: 50 }],
    };
    expect(figuresOver(times(10))).toEqual(shown);
    expect(figuresOver(times(11))).toEqual(shown);
  });

  it('goes by the households each figure is worked out over, not by all of them', () => {
    const report = figuresOver([
      ...times(9),
      ...times(20, { active: false, stayed: null, weeks: 0, planned: [], tasks: [] }),
    ]);
    expect(report).toEqual({
      ...nothing,
      countries: [
        { country: 'BE', active: null, done: null, minutesPerWeek: null },
        ...nothing.countries,
      ],
    });
  });

  it('asks 10 households that have a ready-made task, also for the share that has it', () => {
    const without = { tasks: [], planned: [work({ template: null, area: null })] };
    expect(figuresOver([...times(9), ...times(31, without)])).toMatchObject({
      tasks: [],
      areas: [],
    });
    expect(figuresOver([...times(10), ...times(30, without)]).tasks).toMatchObject([
      { template: 'vacuum', households: 25 },
    ]);
  });

  it('asks as many that planned the task, for how often it is and what was done', () => {
    const idle = { planned: [work({ template: null })] };
    expect(figuresOver([...times(9), ...times(5, idle)]).tasks).toEqual([
      {
        template: 'vacuum',
        households: 'over 90',
        minutes: 30,
        timesInFourWeeks: null,
        done: null,
      },
    ]);
  });

  it('names no country with fewer, and puts those together', () => {
    const report = (others: number) =>
      figuresOver([
        ...times(12),
        ...times(9, { country: 'NL' }),
        ...times(others, { country: 'FR' }),
      ]).countries.map(({ country, active }) => [country, active]);
    expect(report(0)).toEqual([
      ['BE', 10],
      [null, null],
    ]);
    expect(report(1)).toEqual([
      ['BE', 10],
      [null, 10],
    ]);
    expect(report(10)).toEqual([
      ['BE', 10],
      ['FR', 10],
      [null, null],
    ]);
  });
});

describe('rounding', () => {
  it('rounds the number of households down to a multiple of 5', () => {
    expect(figuresOver(times(14)).active).toBe(10);
    expect(figuresOver(times(15)).active).toBe(15);
  });

  it('rounds a share to 5%, and says only “under 10%” or “over 90%” at the ends', () => {
    const stayed = (yes: number, no: number) =>
      figuresOver([...times(yes), ...times(no, { stayed: false })]).stayed;
    expect(stayed(0, 20)).toBe('under 10');
    expect(stayed(1, 19)).toBe('under 10');
    expect(stayed(2, 18)).toBe(10);
    expect(stayed(4, 7)).toBe(35);
    expect(stayed(18, 2)).toBe(90);
    expect(stayed(19, 1)).toBe('over 90');
    expect(stayed(20, 0)).toBe('over 90');
  });

  it('rounds minutes to 5', () => {
    const planned = [work({ minutes: 33 })];
    const tasks = [{ template: 'vacuum' as const, minutes: 33 }];
    expect(figuresOver(times(10, { weeks: 1, planned, tasks }))).toMatchObject({
      tasks: [{ minutes: 35, timesInFourWeeks: 4 }],
      areas: [{ minutesPerWeek: 35 }],
    });
  });
});

describe('one household', () => {
  it('counts once, however much it plans', () => {
    const large = household({
      planned: Array.from({ length: 500 }, () => work({ done: false, minutes: 60 })),
      tasks: [
        { template: 'vacuum', minutes: 60 },
        { template: 'vacuum', minutes: 90 },
      ],
    });
    const small = { planned: [work()] };
    expect(figuresOver([large, ...times(10, small)])).toMatchObject({
      done: 'over 90',
      tasks: [{ minutes: 30, timesInFourWeeks: 1, done: 'over 90' }],
      areas: [{ minutesPerWeek: 10 }],
    });
  });

  it('has the middle of the two figures in the middle when their number is even', () => {
    const minutes = (value: number) => ({ weeks: 1, planned: [work({ minutes: value })] });
    expect(
      figuresOver([...times(5, minutes(20)), ...times(5, minutes(40))]).areas[0]?.minutesPerWeek,
    ).toBe(30);
  });
});
