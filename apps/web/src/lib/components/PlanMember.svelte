<script lang="ts">
  import type { SubmitFunction } from '$app/forms';
  import { snapshot } from '$app/navigation';
  import Icon from '#lib/components/Icon.svelte';
  import PlanItem from '#lib/components/PlanItem.svelte';
  import PlanMemberFace from '#lib/components/PlanMemberFace.svelte';
  import type { ShownItem, ShownMember } from '#lib/hooks/use-plan.svelte.js';
  import caretDown from '#lib/icons/caret-down.js';
  import { untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';

  /**
   * What another member does in a week's plan, folded to their name and how far they are. Printed, it
   * is all there (`app.css`).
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
    /** What it is kept by, unique on the page. */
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
  <details bind:open data-list class="group/member">
    <summary
      class="group/row flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-md py-2 [&::-webkit-details-marker]:hidden"
    >
      <PlanMemberFace {member} heading={4} />
      <Icon path={caretDown} class="size-4 text-muted-foreground group-open/member:rotate-180" />
    </summary>
    <ul aria-label={member.heading} class="flex flex-col divide-y border-t">
      {#each member.items as item (item.id)}
        <PlanItem {item} {submit} {takeBack} {skipFeedback} handle={handleOf(item)} />
      {/each}
    </ul>
  </details>
{:else}
  <div class="flex min-h-14 items-center gap-3 py-2">
    <PlanMemberFace {member} heading={4} />
  </div>
{/if}
