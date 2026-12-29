<script lang="ts">
  import type { SubmitFunction } from '$app/forms';
  import Icon from '#lib/components/Icon.svelte';
  import PlanItem from '#lib/components/PlanItem.svelte';
  import PlanMemberFace from '#lib/components/PlanMemberFace.svelte';
  import type { ShownItem, ShownOwn } from '#lib/hooks/use-plan.svelte.js';
  import caretDown from '#lib/icons/caret-down.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { Attachment } from 'svelte/attachments';

  /**
   * The reader's own tasks in a week's plan: what there is to do, today first, and folded below it
   * what was done before they opened the plan (ADR-0049 §3).
   */
  let {
    own,
    id,
    submit,
    takeBack,
    skipFeedback,
    handleOf,
  }: {
    own: ShownOwn;
    /** What its ids start with: unique on the page. */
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
</script>

<div class="flex items-center gap-3"><PlanMemberFace member={own} heading={3} /></div>

{#each own.groups as group (group.id)}
  {#if group.heading}
    <h4 id={group.id} class="pt-4 text-sm font-semibold text-muted-foreground">{group.heading}</h4>
  {/if}
  <ul
    aria-labelledby={group.heading ? group.id : undefined}
    aria-label={group.heading ? undefined : own.heading}
    class={['flex flex-col divide-y', !group.heading && 'mt-3 border-t']}
  >
    {@render tasks(group.items)}
  </ul>
{/each}

<!-- Below them, as the last one just ticked stays where it is. -->
{#if own.allDone}
  <p class="py-3 font-medium">{own.allDone}</p>
{/if}

{#if own.done.length > 0}
  <details data-list class="group/done mt-3 border-t">
    <summary
      class="flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-md py-2 [&::-webkit-details-marker]:hidden"
    >
      <span class="flex min-w-0 grow flex-col">
        <span id="{id}-done">{m['plan.group-done']()}</span>
        <span class="text-sm text-muted-foreground">
          {m['plan.list-tasks']({ count: own.done.length })}
        </span>
      </span>
      <Icon path={caretDown} class="size-4 text-muted-foreground group-open/done:rotate-180" />
    </summary>
    <ul aria-labelledby="{id}-done" class="flex flex-col divide-y border-t">
      {@render tasks(own.done)}
    </ul>
  </details>
{/if}

{#snippet tasks(items: ShownItem[])}
  {#each items as item (item.id)}
    <PlanItem {item} {submit} {takeBack} {skipFeedback} handle={handleOf(item)} />
  {/each}
{/snippet}
