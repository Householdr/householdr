<script lang="ts">
  import { resolve } from '$app/paths';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * The menu of a household's pages (ADR-0011 §2, clarification), with only places that every member
   * may open. A phone has it at the bottom of the screen, a wide window beside the page. Where a bar
   * would take too much of the window, it comes before the page and scrolls with it (UI-7).
   */
  let { household, alone, path }: { household: string; alone: boolean; path: string } = $props();

  const links = $derived([
    { href: resolve('/households/[household]/plan', { household }), text: m['plan.title']() },
    { href: resolve('/households/[household]/tasks', { household }), text: m['tasks.title']() },
    // Alone, there is nobody to compare it with (ADR-0036 §2).
    ...(alone
      ? []
      : [
          {
            href: resolve('/households/[household]/balances', { household }),
            text: m['household.balances'](),
          },
        ]),
    { href: resolve('/households/[household]', { household }), text: m['menu.household']() },
  ]);
</script>

<!-- The shadow covers the part of a pixel that some screens leave open below a bar. -->
<nav
  data-menu
  aria-label={m['menu.title']()}
  class="mx-auto w-full max-w-lg px-4 pt-2 print:hidden docked:sticky docked:bottom-0 docked:z-10 docked:order-last docked:mt-auto docked:max-w-none docked:border-t docked:bg-card docked:px-2 docked:pt-0 docked:pb-[env(safe-area-inset-bottom)] docked:text-sm docked:shadow-[0_2px_var(--card)] beside:fixed beside:start-[calc(50%-28rem)] beside:top-20 beside:w-44 beside:p-0"
>
  <ul class="mx-auto flex max-w-lg flex-wrap justify-around py-1.5 beside:flex-col">
    {#each links as { href, text } (href)}
      <li>
        <a
          {href}
          aria-current={href === path ? 'page' : undefined}
          class={[
            'flex min-h-11 min-w-11 items-center justify-center px-1 text-foreground underline-offset-8 beside:justify-start',
            href === path ? 'font-semibold underline decoration-2' : 'hover:underline',
          ]}
        >
          {text}
        </a>
      </li>
    {/each}
  </ul>
</nav>
