<script lang="ts" module>
  import type { ResolvedPathname } from '$app/types';

  /** A page above this one, by its own address. */
  export interface Crumb {
    href: ResolvedPathname;
    text: string;
  }
</script>

<script lang="ts">
  import Icon from '#lib/components/Icon.svelte';
  import caretLeft from '#lib/icons/caret-left.js';
  import caretRight from '#lib/icons/caret-right.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * Where a page belongs, from its item of the menu down (ADR-0049 §2). A phone shows one step up. The
   * page itself is text: a link to it would lose what was typed.
   */
  let { trail, current }: { trail: readonly Crumb[]; current: string } = $props();
</script>

<nav aria-label={m['breadcrumb.title']()} class="print:hidden">
  <ol class="flex flex-wrap items-center text-sm">
    {#each trail as { href, text }, i (href)}
      <li class={['items-center', i === trail.length - 1 ? 'flex' : 'hidden sm:flex']}>
        <Icon
          path={caretLeft}
          class="me-1 size-4 text-muted-foreground sm:hidden rtl:-scale-x-100"
        />
        <a {href} class="flex min-h-11 min-w-11 items-center underline underline-offset-4">
          {text}
        </a>
        <Icon
          path={caretRight}
          class="mx-2 hidden size-3 text-muted-foreground sm:block rtl:-scale-x-100"
        />
      </li>
    {/each}
    <li class="hidden text-muted-foreground sm:block">
      <span aria-current="page">{current}</span>
    </li>
  </ol>
</nav>
