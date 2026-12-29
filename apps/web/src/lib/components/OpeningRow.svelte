<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '#lib/components/Icon.svelte';
  import RowFace, { type RowFaceProps } from '#lib/components/RowFace.svelte';
  import caretDown from '#lib/icons/caret-down.js';

  interface Props extends RowFaceProps {
    /** Whether it starts open, as with an error in it (ADR-0049 §8). */
    open?: boolean;
    /** Shared by rows of which one is open at a time. */
    name?: string;
    /** The address of what it opens, for a link that leads into it. */
    id?: string;
    children: Snippet;
  }
  /**
   * A row of a `<ul class="rows">` in a card that opens in place, also without JavaScript. On paper
   * every one is open (`data-list`).
   */
  let { open = false, name, id, children, ...face }: Props = $props();
</script>

<li>
  <details {open} {name} data-list class="group/opening">
    <summary
      class="group/row flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-md py-2 [&::-webkit-details-marker]:hidden"
    >
      <RowFace {...face} />
      <Icon path={caretDown} class="size-4 text-muted-foreground group-open/opening:rotate-180" />
    </summary>
    <div {id} class="flex scroll-mt-20 flex-col gap-4 pt-2 pb-4">{@render children()}</div>
  </details>
</li>
