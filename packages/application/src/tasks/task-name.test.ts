import { describe, expect, it } from 'vitest';
import { areaNameOf, byName, taskNameOf } from './task-name';

// A name of its own, or its template's, which the page says in the reader's language (ADR-0016 §6).
describe('task and area names', () => {
  it('names a task by its own name, or else by its template', () => {
    expect(taskNameOf({ name: 'Ramen', template: null })).toEqual({ name: 'Ramen' });
    expect(taskNameOf({ name: null, template: 'clean-oven' })).toEqual({ template: 'clean-oven' });
    // Renamed: its own name wins.
    expect(taskNameOf({ name: 'Oven', template: 'clean-oven' })).toEqual({ name: 'Oven' });
    expect(() => taskNameOf({ name: null, template: null })).toThrow();
  });

  it('names an area by its own name, or else by its catalogue area', () => {
    expect(areaNameOf({ name: 'Zolder', template: null })).toEqual({ name: 'Zolder' });
    expect(areaNameOf({ name: null, template: 'kitchen' })).toEqual({ area: 'kitchen' });
    expect(() => areaNameOf({ name: null, template: null })).toThrow();
  });

  it('orders own names first, by name, then templates by slug, then by id', () => {
    const list = [
      { id: '3', template: 'clean-oven' as const },
      { id: '2', name: 'Ramen' },
      { id: '1', name: 'Afwas' },
      { id: '0', template: 'clean-oven' as const },
      { id: '4', template: 'bin-paper' as const },
    ];
    expect(list.toSorted(byName).map(({ id }) => id)).toEqual(['1', '2', '4', '0', '3']);
  });
});
