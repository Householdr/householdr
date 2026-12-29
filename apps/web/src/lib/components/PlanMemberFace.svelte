<script lang="ts">
  import ProgressBar from '#lib/components/ProgressBar.svelte';
  import RowFace from '#lib/components/RowFace.svelte';
  import type { ShownMember } from '#lib/hooks/use-plan.svelte.js';
  import { untrack } from 'svelte';

  /** Whose tasks of a week's plan these are, and how far they are (ADR-0049 §3). */
  let {
    member,
    heading,
  }: {
    member: ShownMember;
    /** The level of the heading that their name is. */
    heading: 3 | 4;
  } = $props();

  // For someone else it comes or goes only when the plan is opened, as it may take a line of its own,
  // which would move the tasks below it under a finger (UI-12). Its number follows.
  const waited = untrack(() => member.waits);
  const waits = $derived(member.yours || waited ? member.waits : null);
</script>

<RowFace
  text={member.heading}
  {detail}
  {heading}
  person={{ name: member.name, own: member.yours }}
/>

{#snippet detail()}
  {#if member.items.length > 0}
    {member.progress}
    {#if waits}
      <span class="ms-1 text-foreground">{waits}</span>
    {:else if waited && !member.yours}
      <span class="invisible ms-1 before:content-[attr(data-text)]" data-text={waited}></span>
    {/if}
    {#if member.part !== null}
      <span class="mt-1 block"><ProgressBar part={member.part} /></span>
    {/if}
  {:else}
    {member.nothing}
  {/if}
{/snippet}
