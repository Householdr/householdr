<script lang="ts">
  import Icon from '#lib/components/Icon.svelte';
  import calendarCheck from '#lib/icons/calendar-check.js';
  import calendarCheckFill from '#lib/icons/calendar-check-fill.js';
  import house from '#lib/icons/house.js';
  import houseFill from '#lib/icons/house-fill.js';
  import listChecks from '#lib/icons/list-checks.js';
  import listChecksFill from '#lib/icons/list-checks-fill.js';
  import scales from '#lib/icons/scales.js';
  import scalesFill from '#lib/icons/scales-fill.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionOf } from '#lib/section-of.js';
  import { sectionLink } from '#lib/sections.js';

  /**
   * The menu of a household's pages (ADR-0011 §2, clarification), with only places that every member
   * may open. A phone has it at the bottom of the screen, a wide window beside the page. Where a bar
   * would take too much of the window, it comes before the page and scrolls with it (UI-7). It marks
   * the item a page belongs to on the pages below it too (ADR-0049 §2).
   */
  let { household, alone, path }: { household: string; alone: boolean; path: string } = $props();

  const icons = {
    plan: [calendarCheck, calendarCheckFill],
    tasks: [listChecks, listChecksFill],
    balances: [scales, scalesFill],
    household: [house, houseFill],
  } as const;
  const current = $derived(sectionOf(path));
  const links = $derived(
    (['plan', 'tasks', 'balances', 'household'] as const)
      // Alone, there is nobody to compare it with (ADR-0036 §2).
      .filter((section) => !alone || section !== 'balances')
      .map((section) => ({ section, ...sectionLink(section, household) })),
  );
</script>

<!-- The shadow covers the part of a pixel that some screens leave open below a bar. -->
<nav
  data-menu
  aria-label={m['menu.title']()}
  class="mx-auto w-full max-w-lg px-4 pt-2 print:hidden docked:sticky docked:bottom-0 docked:z-10 docked:order-last docked:mt-auto docked:max-w-none docked:border-t docked:bg-card docked:px-2 docked:pt-0 docked:pb-[env(safe-area-inset-bottom)] docked:text-sm docked:shadow-[0_2px_var(--card)] beside:sticky beside:top-0 beside:mx-0 beside:self-start beside:px-0 beside:pt-6"
>
  <ul class="mx-auto flex max-w-lg flex-wrap justify-around gap-1 py-1.5 beside:flex-col">
    {#each links as { section, href, text } (section)}
      {@const here = section === current}
      <li>
        <a
          {href}
          aria-current={here ? (href === path ? 'page' : 'true') : undefined}
          class={[
            'group/item flex min-h-13 min-w-16 flex-col items-center justify-center gap-0.5 px-1 text-foreground underline-offset-4 docked:text-xs beside:min-h-11 beside:flex-row beside:justify-start beside:gap-3 beside:rounded-md beside:px-3',
            here
              ? 'font-semibold forced-colors:underline beside:bg-accent beside:text-accent-foreground'
              : 'hover:underline',
          ]}
        >
          <span
            class={[
              'flex h-7 w-12 items-center justify-center rounded-full beside:w-auto',
              here && 'bg-accent text-accent-foreground',
            ]}
          >
            <Icon path={icons[section][here ? 1 : 0]} />
          </span>
          {text}
        </a>
      </li>
    {/each}
  </ul>
</nav>
