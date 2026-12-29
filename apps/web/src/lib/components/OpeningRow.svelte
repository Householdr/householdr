<script lang="ts">
  import { page } from '$app/state';
  import type { Snippet } from 'svelte';
  import Icon from '#lib/components/Icon.svelte';
  import RowFace, { type RowFaceProps } from '#lib/components/RowFace.svelte';
  import caretDown from '#lib/icons/caret-down.js';

  interface Props extends RowFaceProps {
    /**
     * Whether the page opens it, as with an error in it (ADR-0049 §8): again after every answer of the
     * server, also when the reader closed it in between.
     */
    open?: boolean;
    /** Shared by rows of which the reader opens one at a time. The page can open several. */
    name?: string;
    /** The address of what it opens, for a link that leads into it. */
    id?: string;
    /** In front of what opens it, such as a checkbox. */
    before?: Snippet;
    /** At most one button, for something that waits. */
    beside?: Snippet;
    children: Snippet;
  }
  /**
   * A row of a `<ul class="rows">` in a card that opens in place, also without JavaScript. On paper
   * every one is open (`data-list`), so what doesn't belong there, such as a form, is `print:hidden`.
   */
  let { open = false, name, id, before, beside, children, ...face }: Props = $props();

  let row: HTMLDetailsElement;
  $effect(() => {
    // Every answer is another object, so this runs again for each.
    const answer: unknown = page.form;
    if (open && answer !== undefined) row.open = true;
  });
</script>

<li data-row class="@container/row flex flex-wrap items-start gap-x-3">
  <div class="flex min-w-0 flex-1 basis-48 items-start gap-3">
    {#if before}<div class="flex min-h-14 items-center">{@render before()}</div>{/if}
    <details
      bind:this={row}
      {open}
      name={open ? undefined : name}
      data-list
      class="group/opening min-w-0 grow"
    >
      <summary
        class="group/row flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-md py-2 [&::-webkit-details-marker]:hidden"
      >
        <RowFace {...face} />
        <Icon path={caretDown} class="size-4 text-muted-foreground group-open/opening:rotate-180" />
      </summary>
      <div {id} class="flex scroll-mt-20 flex-col gap-4 pt-2 pb-4">{@render children()}</div>
    </details>
  </div>
  {#if beside}<div class="flex min-h-14 items-center">{@render beside()}</div>{/if}
</li>
