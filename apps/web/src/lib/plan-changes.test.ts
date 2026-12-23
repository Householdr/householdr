import { describe, expect, it } from 'vitest';
import type { WeekData } from '#lib/hooks/use-plan.svelte.js';
import { planChangesSaid } from './plan-changes';
import { inLanguage } from './testing';

// What an open plan says of what others changed, from its data before and after (ADR-0019 §4).

type Assigned = WeekData['members'][number]['assignments'][number];

const people = { sam: 'Sam', alex: 'Alex', robin: 'Robin' };
type Person = keyof typeof people;

/** A task by its name, which is its id too, done by `doers` if any. */
const item = (task: string, ...doers: Person[]) =>
  ({
    id: task,
    task,
    completion: doers.length > 0 ? { doers: doers.map((id) => ({ id, name: people[id] })) } : null,
  }) as Assigned;

/** A week with each member's tasks. */
const week = (
  tasks: Partial<Record<Person, Assigned[]>>,
  status: WeekData['status'] = 'published',
) =>
  ({
    start: '2026-10-05',
    status,
    members: Object.entries(tasks).map(([id, assignments]) => ({ id, assignments })),
    unassigned: [],
  }) as unknown as WeekData;

/** The plan's page as Robin sees it. */
const page = (thisWeek: WeekData | null, nextWeek: WeekData | null = null) => ({
  you: 'robin',
  locale: 'en-BE',
  thisWeek,
  nextWeek,
});

const said = (before: object, after: object, locale: 'en' | 'nl' = 'en') =>
  inLanguage(locale, () => Promise.resolve(planChangesSaid(before, after)));

describe('what an open plan says of a change', () => {
  const before = page(week({ sam: [item('Dishes'), item('Vacuum')], alex: [] }));

  it('is which task is done, and by whom, the reader as “you”', async () => {
    const bySam = page(week({ sam: [item('Dishes', 'sam'), item('Vacuum')], alex: [] }));
    expect(await said(before, bySam)).toBe('Dishes: done by Sam.');
    expect(await said(before, bySam, 'nl')).toBe('Dishes: gedaan door Sam.');
    const together = page(week({ sam: [item('Dishes', 'sam', 'robin'), item('Vacuum')] }));
    expect(await said(before, together)).toBe('Dishes: done by Sam and you.');
  });

  it('is how many are done, when several are at once', async () => {
    const after = page(week({ sam: [item('Dishes', 'sam'), item('Vacuum', 'alex')] }));
    expect(await said(before, after)).toBe('2 tasks were marked done.');
  });

  it('is that a task is open again', async () => {
    const done = page(week({ sam: [item('Dishes', 'sam'), item('Vacuum')], alex: [] }));
    expect(await said(done, before)).toBe('Dishes is open again.');
  });

  it('is only that the plan changed when tasks move, come or go: never why or whose doing', async () => {
    const moved = page(week({ sam: [item('Dishes')], alex: [item('Vacuum')] }));
    const gone = page(week({ sam: [item('Dishes')], alex: [] }));
    expect(await said(before, moved)).toBe('The plan changed.');
    expect(await said(before, gone)).toBe('The plan changed.');
    expect(await said(gone, before)).toBe('The plan changed.');
  });

  it('is that a week’s plan is published, whether or not its draft was shown', async () => {
    const tasks = { sam: [item('Dishes')] };
    expect(await said(page(null), page(week(tasks)))).toBe('This week’s plan is published.');
    expect(await said(page(null, week(tasks, 'draft')), page(null, week(tasks)))).toBe(
      'Next week’s plan is published.',
    );
  });

  it('is nothing when nothing changed, or on a page without a plan', async () => {
    expect(await said(before, before)).toBe('');
    expect(await said({ name: 'Ash Lane' }, { name: 'Elm Lane' })).toBe('');
  });
});
