<script lang="ts">
  import ProgressBar from '#lib/components/ProgressBar.svelte';
  import RowFace from '#lib/components/RowFace.svelte';
  import type { ShownMember } from '#lib/hooks/use-plan.svelte.js';

  /** Whose tasks of a week's plan these are, and how far they are (ADR-0049 §3). */
  let {
    member,
    heading,
  }: {
    member: ShownMember;
    /** The level of the heading that their name is. */
    heading: 3 | 4;
  } = $props();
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
    {#if member.waits}<span class="ms-1 text-foreground">{member.waits}</span>{/if}
    {#if member.part !== null}
      <span class="mt-1 block"><ProgressBar part={member.part} /></span>
    {/if}
  {:else}
    {member.nothing}
  {/if}
{/snippet}
