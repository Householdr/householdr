<script lang="ts">
  import type { Snippet } from 'svelte';
  import Avatar from '#lib/components/Avatar.svelte';
  import Breadcrumb from '#lib/components/Breadcrumb.svelte';
  import type { Crumb, Person } from '#lib/links.js';
  import { pageStatusId } from '#lib/page-status.js';

  interface Props {
    title: string;
    /** The title's, for a list that has it as its name. */
    id?: string;
    /** The pages above this one: none for the four of the menu, or a page that goes step by step. */
    trail?: readonly Crumb[];
    /** What introduces the page, in one sentence at most. */
    intro?: string;
    /** What became of what was just sent, such as that it is saved, for a page that can say so. */
    status?: string;
    /** Whoever the page is about. */
    person?: Person;
    /** At most one main button, and at most one other. */
    actions?: Snippet;
  }
  /** What every page starts with, above its cards (ADR-0049 §1, §2). */
  let { title, id, trail = [], intro, status, person, actions }: Props = $props();
</script>

<header class="flex flex-col gap-2 px-1">
  {#if trail.length > 0}
    <Breadcrumb {trail} current={title} />
  {/if}
  <!-- What a button opens hangs from this whole row, so it stays within a narrow page. -->
  <div class="relative flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
    <div class="flex min-w-0 items-center gap-3">
      {#if person}<Avatar {...person} />{/if}
      <h1 {id} class="min-w-0 text-2xl font-semibold wrap-break-word">{title}</h1>
    </div>
    {#if actions}
      <div class="flex flex-wrap gap-2 print:hidden">{@render actions()}</div>
    {/if}
  </div>
  <!-- In place while it is empty, so that it is announced (UI-12). A form that went through moves
       the focus here, as its button can be far below. -->
  {#if status !== undefined}
    <p
      id={pageStatusId}
      role="status"
      tabindex="-1"
      class="scroll-mt-4 wrap-break-word empty:hidden"
    >
      {status}
    </p>
  {/if}
  {#if intro}<p>{intro}</p>{/if}
</header>
