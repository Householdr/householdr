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
    children: Snippet;
  }
  /** A row of a `<ul class="rows">` in a card that opens in place, also without JavaScript. */
  let { open = false, name, children, ...face }: Props = $props();
</script>

<li>
  <details {open} {name} class="group/opening">
    <summary
      class="group/row flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-md py-2 [&::-webkit-details-marker]:hidden"
    >
      <RowFace {...face} />
      <Icon path={caretDown} class="size-4 text-muted-foreground group-open/opening:rotate-180" />
    </summary>
    <div class="flex flex-col gap-4 pt-2 pb-4">{@render children()}</div>
  </details>
</li>
