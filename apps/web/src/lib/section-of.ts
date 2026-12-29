/** The four pages of a household's menu, which every other page of it belongs to (ADR-0049 §2). */
export type Section = 'plan' | 'tasks' | 'balances' | 'household';

/** The section of a household's page at `path`: the household itself, but for the other three. */
export function sectionOf(path: string): Section {
  const [, , , section] = path.split('/');
  return section === 'plan' || section === 'tasks' || section === 'balances'
    ? section
    : 'household';
}
