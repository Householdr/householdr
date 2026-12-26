import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isFixedWindow, isTaskDuration, isTaskInterval } from '../tasks/task';
import {
  appliesToHome,
  isTemplateKey,
  templateKeys,
  templates,
  type TaskTemplate,
} from './catalogue';
import { catalogueAreas, homeFeatures, type HomeFeature } from './lists';

// Every slug the catalogue has ever had. A household's copy takes its name from its template's
// slug (ADR-0016 §6), so a slug is never removed or reused: add new ones here, never delete one.
const EVER = [
  'cook-dinner',
  'set-table',
  'load-dishwasher',
  'empty-dishwasher',
  'wash-up',
  'wipe-kitchen',
  'clean-fridge',
  'clean-oven',
  'clean-toilets',
  'clean-bathroom',
  'change-towels',
  'tidy-living-room',
  'vacuum',
  'mop',
  'dust',
  'water-plants',
  'clean-windows',
  'change-bedding',
  'tidy-toys',
  'wash-laundry',
  'fold-laundry',
  'ironing',
  'take-out-rubbish',
  'bin-general',
  'bin-recycling',
  'bin-paper',
  'bin-organic',
  'mow-lawn',
  'weed-garden',
  'trim-hedges',
  'sweep-outside',
  'wash-car',
  'feed-pets',
  'walk-dog',
  'clean-litter',
  'groceries',
  'plan-meals',
  'bills-and-post',
];

// The template catalogue (ADR-0007 §6), checked as data: what any template must be.
describe('the template catalogue', () => {
  it('keeps every slug it ever had, and has each in that list', () => {
    // A retired template stays in the catalogue, so the two lists are always the same.
    expect(templateKeys.toSorted()).toEqual(EVER.toSorted());
  });

  it('has the seeds the ADRs allow', () => {
    for (const key of templateKeys) {
      const { duration, burden, minimumAge, schedule } = templates[key];
      expect(isTaskDuration(duration), key).toBe(true);
      expect(burden, key).toBeGreaterThan(0);
      expect(Number.isInteger(minimumAge) && minimumAge >= 1 && minimumAge <= 17, key).toBe(true);
      if (schedule.kind === 'since-last-done') {
        expect(isTaskInterval(schedule.every), key).toBe(true);
      } else if (schedule.timing.kind === 'fixed') {
        expect(isFixedWindow(schedule.timing.from, schedule.timing.to), key).toBe(true);
      }
    }
  });

  it('puts only fixed tasks on a frequency outside the calendar', () => {
    for (const key of templateKeys) {
      const { outsideCalendar, schedule } = templates[key];
      if (outsideCalendar) {
        expect(schedule.kind === 'frequency' && schedule.timing.kind === 'fixed', key).toBe(true);
      }
    }
  });

  it('has a template in every area', () => {
    const used = new Set(templateKeys.map((key) => templates[key].area));
    expect([...catalogueAreas].filter((area) => !used.has(area))).toEqual([]);
  });

  it('knows its own slugs', () => {
    expect(isTemplateKey('clean-oven')).toBe(true);
    expect(isTemplateKey('nope')).toBe(false);
    expect(isTemplateKey('toString')).toBe(false);
  });
});

describe('the templates that apply to a home (ADR-0007 §2 step 3, §6)', () => {
  const applying = (...home: HomeFeature[]) =>
    templateKeys.filter((key) => appliesToHome(templates[key], home));

  it('are those of every home, and those that need the answers given', () => {
    const none = applying();
    expect(none).toContain('cook-dinner');
    expect(none).toContain('wash-up');
    for (const key of ['load-dishwasher', 'mow-lawn', 'wash-car', 'feed-pets', 'tidy-toys']) {
      expect(none).not.toContain(key);
    }
    expect(applying('garden')).toEqual(expect.arrayContaining([...none, 'mow-lawn']));
    // Nobody washes up by hand every day with a dishwasher.
    const dishwasher = applying('dishwasher');
    expect(dishwasher).toContain('load-dishwasher');
    expect(dishwasher).not.toContain('wash-up');
  });

  it('are asked about nothing no template needs', () => {
    const needed = new Set(
      templateKeys.flatMap((key) => Object.keys((templates[key] as TaskTemplate).appliesTo)),
    );
    expect([...needed].toSorted()).toEqual([...homeFeatures].toSorted());
  });

  it('depend only on the answers each needs (TEST-1)', async () => {
    const home = fc.subarray([...homeFeatures]);
    await fc.assert(
      fc.property(fc.constantFrom(...templateKeys), home, home, (key, one, other) => {
        const template: TaskTemplate = templates[key];
        const same = homeFeatures.every(
          (f) => template.appliesTo[f] === undefined || one.includes(f) === other.includes(f),
        );
        if (same) expect(appliesToHome(template, one)).toBe(appliesToHome(template, other));
        const needs = homeFeatures.filter((f) => template.appliesTo[f]);
        const without = homeFeatures.filter((f) => template.appliesTo[f] === false);
        const met = [...one.filter((f) => !without.includes(f)), ...needs];
        expect(appliesToHome(template, met)).toBe(true);
      }),
    );
  });
});
