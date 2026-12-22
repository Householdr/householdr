import { describe, expect, it } from 'vitest';
import { isFixedWindow, isTaskDuration, isTaskInterval } from '../tasks/task';
import { catalogueAreas, isTemplateKey, templateKeys, templates } from './catalogue';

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
