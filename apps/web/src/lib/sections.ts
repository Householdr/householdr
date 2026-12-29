import { resolve } from '$app/paths';
import { m } from '#lib/paraglide/messages.js';
import type { Section } from '#lib/section-of.js';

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

/** The breadcrumb of a page below the page of the member `name`. */
export const memberTrail = (params: { household: string; member: string }, name: string) => [
  sectionLink('household', params.household),
  { href: resolve('/households/[household]/members/[member]', params), text: name },
];

/**
 * Where a breadcrumb outside a household starts, from the layout's `trailFrom`: the reader's household,
 * or their households, unless they have one.
 */
export const trailStart = (household: string | null) =>
  household === null
    ? { href: resolve('/'), text: m['home.title']() }
    : sectionLink('household', household);
