<script lang="ts">
  import type { SubmitFunction } from '$app/forms';
  import { snapshot } from '$app/navigation';
  import PlanItem from '#lib/components/PlanItem.svelte';
  import type { ShownItem, ShownMember } from '#lib/hooks/use-plan.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';

  /**
   * What one member does in a week's plan, folded to their name and how far they are, except for
   * the reader's own. Printed, it is all there (`app.css`).
   */
  let {
    member,
    id,
    submit,
    takeBack,
    skipFeedback,
    handleOf,
  }: {
    member: ShownMember;
    /** The id of the heading with their name. */
    id: string;
    /** How a task's forms are sent, with the focus kept (UI-7). */
    submit: (...targets: string[]) => SubmitFunction;
    /** Takes back that a task was marked done without a connection, with the focus kept. */
    takeBack: (occurrence: string, ...targets: string[]) => Promise<void>;
    /** Takes away the question how a task was, with the focus kept (UI-7). */
    skipFeedback: (completion: string, ...targets: string[]) => void;
    /** What a task is dragged by, for a head who may move it. */
    handleOf: (item: ShownItem) => Attachment<HTMLElement> | undefined;
  } = $props();

  // Only how it starts: from then on it is open or not as its reader leaves it, whatever is sent or
  // loaded (ADR-0019 §4).
  let open = $state(untrack(() => member.startsOpen));
  // Also after going to another page and back.
  snapshot({
    id: untrack(() => `list-${id}`),
    capture: () => open,
    restore: (was) => {
      open = was;
    },
  });
</script>

{#if member.items.length > 0}
  <details bind:open data-list>
    <!-- Its own marker shows it opens, and the padding makes it 44 px high (UI-8). -->
    <summary class="min-h-11 cursor-pointer px-4 py-2.5 wrap-break-word">
      <h3 {id} class="inline font-semibold">{member.heading}</h3>
      <span class="ms-1 text-sm text-muted-foreground">{member.progress}</span>
      {#if member.waits}
        <span class="ms-1 text-sm">{member.waits}</span>
      {/if}
    </summary>
    <ul aria-labelledby={id} class="flex flex-col divide-y border-t">
      {#each member.items as item (item.id)}
        <PlanItem {item} {submit} {takeBack} {skipFeedback} handle={handleOf(item)} />
      {/each}
    </ul>
  </details>
{:else}
  <div class="flex flex-wrap items-baseline gap-x-2 px-4 py-2.5">
    <h3 {id} class="min-w-0 font-semibold wrap-break-word">{member.heading}</h3>
    <p class="text-sm text-muted-foreground">{m['plan.nothing']()}</p>
  </div>
{/if}
