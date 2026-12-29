<script lang="ts">
  import type { Snippet } from 'svelte';
  import Avatar from '#lib/components/Avatar.svelte';
  import Breadcrumb from '#lib/components/Breadcrumb.svelte';
  import type { Crumb } from '#lib/links.js';

  interface Props {
    title: string;
    /** The pages above this one: none for the four of the menu, or a page that goes step by step. */
    trail?: readonly Crumb[];
    /** What introduces the page, in one sentence at most. */
    intro?: string;
    /** Whoever the page is about. */
    person?: { name: string; own?: boolean };
    /** At most one main button, and at most one other. */
    actions?: Snippet;
  }
  /** What every page starts with, above its cards (ADR-0049 §1, §2). */
  let { title, trail = [], intro, person, actions }: Props = $props();
</script>

<header class="flex flex-col gap-2 px-1">
  {#if trail.length > 0}
    <Breadcrumb {trail} current={title} />
  {/if}
  <!-- What a button opens hangs from this whole row, so it stays within a narrow page. -->
  <div class="relative flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
    <div class="flex min-w-0 items-center gap-3">
      {#if person}<Avatar {...person} />{/if}
      <h1 class="min-w-0 text-2xl font-semibold">{title}</h1>
    </div>
    {#if actions}
      <div class="flex flex-wrap gap-2">{@render actions()}</div>
    {/if}
  </div>
  {#if intro}<p>{intro}</p>{/if}
</header>
