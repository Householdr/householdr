import { describe, expect, it } from 'vitest';
import { sectionOf } from './section-of.js';

describe('the sections of a household (ADR-0049 §2)', () => {
  it.each([
    ['/households/a', 'household'],
    ['/households/a/settings/plan', 'household'],
    ['/households/a/members/b/account', 'household'],
    ['/households/a/plan', 'plan'],
    ['/households/a/plan/ahead', 'plan'],
    ['/households/a/tasks/one-off/c', 'tasks'],
    ['/households/a/balances/b', 'balances'],
    ['/households/plan', 'household'],
  ])('%s belongs to %s', (path, section) => {
    expect(sectionOf(path)).toBe(section);
  });
});
