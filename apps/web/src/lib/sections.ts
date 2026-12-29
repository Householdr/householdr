import { resolve } from '$app/paths';
import { m } from '#lib/paraglide/messages.js';

/** The four pages of a household's menu, which every other page of it belongs to (ADR-0049 §2). */
export type Section = 'plan' | 'tasks' | 'balances' | 'household';

/** The link to a section, for the menu and as the start of a breadcrumb. */
export function sectionLink(section: Section, household: string) {
  const links = {
    plan: { href: resolve('/households/[household]/plan', { household }), text: m['plan.title']() },
    tasks: {
      href: resolve('/households/[household]/tasks', { household }),
      text: m['tasks.title'](),
    },
    balances: {
      href: resolve('/households/[household]/balances', { household }),
      text: m['household.balances'](),
    },
    household: {
      href: resolve('/households/[household]', { household }),
      text: m['menu.household'](),
    },
  };
  return links[section];
}

/** The section that the page at `path` belongs to: the household itself for all but the other three. */
export function sectionOf(path: string, household: string): Section {
  const others = ['plan', 'tasks', 'balances'] as const;
  return (
    others.find((section) => {
      const { href } = sectionLink(section, household);
      return path === href || path.startsWith(`${href}/`);
    }) ?? 'household'
  );
}
