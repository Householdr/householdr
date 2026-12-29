<script lang="ts" module>
  import type { Person } from '#lib/links.js';
  import type { Snippet } from 'svelte';

  export interface RowFaceProps {
    /** What the row is: a name, a setting, a page. */
    text: string;
    /**
     * At most a line about it, such as what it is set to now. It is inside the link, or what opens the
     * row, so never with a link, a button or a field in it.
     */
    detail?: string | Snippet;
    /** One of `lib/icons`, or the person the row is about, whose initials it shows. */
    icon?: string;
    person?: Person;
    /** The level of the heading that the text is, for a row that opens a part of the page. */
    heading?: 2 | 3 | 4;
    /** Red, for removing and deleting only (ADR-0049 §9). */
    destructive?: boolean;
  }
</script>

<script lang="ts">
  import Avatar from '#lib/components/Avatar.svelte';
  import Icon from '#lib/components/Icon.svelte';

  /** What a row shows, whether it is a link, opens in place, or neither (ADR-0049 §1). */
  let { text, detail, icon, person, heading, destructive = false }: RowFaceProps = $props();
</script>

<!-- Either only repeats the text, which needs the room with large text on a phone (UI-16). -->
{#if person}
  <span class="shrink-0 @max-[14rem]/row:hidden"><Avatar {...person} /></span>
{:else if icon}
  <span class="shrink-0 @max-[14rem]/row:hidden">
    <Icon path={icon} class={destructive ? 'size-5 text-destructive' : 'size-5 text-link'} />
  </span>
{/if}
<!-- A heading can't be in a `<span>`. -->
<svelte:element this={heading ? 'div' : 'span'} class="flex min-w-0 grow flex-col wrap-anywhere">
  <svelte:element
    this={heading ? `h${String(heading)}` : 'span'}
    class={['group-hover/row:underline', destructive && 'text-destructive']}
  >
    {text}
  </svelte:element>
  {#if detail}
    <span class="text-sm text-muted-foreground">
      {#if typeof detail === 'string'}{detail}{:else}{@render detail()}{/if}
    </span>
  {/if}
</svelte:element>
