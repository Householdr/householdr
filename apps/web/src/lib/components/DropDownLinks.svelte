<script lang="ts" module>
  import type { ResolvedPathname } from '$app/types';

  export interface DropDownLink {
    href: ResolvedPathname;
    text: string;
    /** At most a line about it. */
    detail?: string;
    /** One of `lib/icons`. */
    icon: string;
  }
</script>

<script lang="ts">
  import Icon from '#lib/components/Icon.svelte';

  /** The links of a `DropDown`: ordinary ones, reached with Tab (ADR-0049 §10). */
  let { links }: { links: readonly DropDownLink[] } = $props();
</script>

<ul>
  {#each links as { href, text, detail, icon } (href)}
    <li>
      <a
        {href}
        class="flex min-h-11 items-center gap-3 rounded-md px-3 py-1.5 text-foreground hover:bg-muted"
      >
        <Icon path={icon} class="size-5 text-link" />
        <span class="flex min-w-0 flex-col">
          {text}
          {#if detail}<span class="text-sm text-muted-foreground">{detail}</span>{/if}
        </span>
      </a>
    </li>
  {/each}
</ul>
