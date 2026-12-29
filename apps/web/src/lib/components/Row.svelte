<script lang="ts">
  import type { ResolvedPathname } from '$app/types';
  import type { Snippet } from 'svelte';
  import Icon from '#lib/components/Icon.svelte';
  import RowFace, { type RowFaceProps } from '#lib/components/RowFace.svelte';
  import arrowSquareOut from '#lib/icons/arrow-square-out.js';
  import caretRight from '#lib/icons/caret-right.js';

  interface Props extends RowFaceProps {
    /** Where it leads. Without it the row is no link and has no arrow. */
    href?: ResolvedPathname;
    /** Another site it leads to, in a new tab, which `text` says. */
    site?: string;
    /** The id of what says whom or what it is about, where rows like it are on the page. */
    describedby?: string;
    /** At most one button, for something that waits, such as inviting someone. */
    beside?: Snippet;
  }
  /** A row of a `<ul class="rows">` in a card, which is a link as a whole (ADR-0049 §1). */
  let { href, site, describedby, beside, ...face }: Props = $props();
  const shape =
    'flex min-h-14 min-w-0 flex-1 basis-48 items-center gap-3 py-2 text-card-foreground';
</script>

{#snippet arrow()}
  <Icon path={caretRight} class="size-4 text-muted-foreground rtl:-scale-x-100" />
{/snippet}

<!-- What is beside it goes below where there is no room, as at 200% on a phone (UI-16). -->
<li data-row class="@container/row relative flex flex-wrap items-center gap-x-3">
  {#if href}
    <!-- The link reaches over the whole row, with what is beside it on top, so the arrow is last. -->
    <a
      {href}
      aria-describedby={describedby}
      class={['group/row rounded-md', shape, beside && 'after:absolute after:inset-0']}
    >
      <RowFace {...face} />
      {#if !beside}{@render arrow()}{/if}
    </a>
  {:else if site}
    <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- not a page of the app -->
    <a href={site} target="_blank" rel="noreferrer" class={['group/row rounded-md', shape]}>
      <RowFace {...face} />
      <Icon path={arrowSquareOut} class="size-4 text-muted-foreground" />
    </a>
  {:else}
    <div class={shape}><RowFace {...face} /></div>
  {/if}
  {#if beside}
    <div class="ms-auto flex min-h-14 items-center gap-3">
      <div class="relative">{@render beside()}</div>
      {#if href}{@render arrow()}{/if}
    </div>
  {/if}
</li>
