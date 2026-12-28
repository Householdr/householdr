<script lang="ts">
  import type { SubmitFunction } from '$app/forms';
  import AlsoDone from '#lib/components/AlsoDone.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import PlanItem from '#lib/components/PlanItem.svelte';
  import PlanMember from '#lib/components/PlanMember.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import type { ShownItem, ShownMember, ShownWeek } from '#lib/hooks/use-plan.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { TaskDrag } from '#lib/task-drag.svelte.js';

  /**
   * One week's plan: who does what, each with why it went to them (ADR-0007 §5), and for heads, a
   * draft's note, what nobody could take, and publishing it early (ADR-0006 §2), or drafting it
   * again for those who joined after it was made (ADR-0002 §1, clarification). In a draft, a head
   * with a mouse can drag a task to another member's list.
   */
  let {
    week,
    alone,
    status,
    problem,
    redraftProblem,
    taskProblem,
    attempt,
    publish,
    submit,
    takeBack,
    skipFeedback,
    drag,
    mayDrag,
    heading = $bindable(),
  }: {
    week: ShownWeek;
    /** Whether it is of a household of one, with nobody to divide with (ADR-0036 §2–§3). */
    alone: boolean;
    /** What publishing it, or marking one of its tasks done or undoing it, did (UI-12). */
    status: string;
    /** Why publishing it didn't go through, if it didn't. */
    problem: string;
    /** Why drafting it again didn't go through, if it didn't. */
    redraftProblem: string;
    /** Why marking one of its tasks done, or undoing it, didn't go through, if it didn't. */
    taskProblem: {
      heading: string;
      message: string;
      fields: { id: string; problem: string }[];
    } | null;
    /** The answer to the last form sent, so a new summary takes the focus again. */
    attempt: unknown;
    /** How the publishing form is sent, with the focus kept (UI-7). */
    publish: SubmitFunction;
    /** How a task's forms are sent, with the focus kept (UI-7). */
    submit: (...targets: string[]) => SubmitFunction;
    /** Takes back that a task was marked done without a connection, with the focus kept. */
    takeBack: (occurrence: string, ...targets: string[]) => Promise<void>;
    /** Takes away the question how a task was, with the focus kept (UI-7). */
    skipFeedback: (completion: string, ...targets: string[]) => void;
    /** Dragging a draft's tasks to other members, for whoever can. */
    drag: TaskDrag | undefined;
    /** Whether whoever has a mouse can, once its code is there. */
    mayDrag: boolean;
    /** The week's heading, which takes the focus once publishing takes its button with it. */
    heading?: HTMLElement;
  } = $props();

  const dragging = $derived(week.draft === null ? undefined : drag);
  /** What `item` is dragged by, for a head who may move it. */
  const handleOf = (item: ShownItem) => (item.move ? dragging?.handle(week.id, item) : undefined);
</script>

<div class="flex max-w-120 flex-col gap-4">
  <h2 id={week.id} tabindex="-1" bind:this={heading} class="text-xl font-semibold wrap-break-word">
    {week.heading}
  </h2>

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key attempt}
    {#if taskProblem}
      <ErrorSummary {...taskProblem} />
    {/if}
  {/key}

  {#if week.draft}
    <div class="flex flex-col gap-2 rounded-lg border p-4">
      <p>{week.draft}</p>
      {#if mayDrag}
        <!-- Its place is there from the start, so that nothing below it moves under a pointer;
             not where it never comes, without JavaScript, as far as the browser says so. -->
        <p
          class={[
            'hidden [@media(hover:hover)_and_(pointer:fine)]:block [@media(scripting:none)]:hidden',
            !dragging && 'invisible',
          ]}
        >
          {m['plan.drag']({ move: m['plan.move']() })}
        </p>
      {/if}
    </div>
  {/if}

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key attempt}
    {#if redraftProblem}
      <ErrorSummary
        heading={alone ? m['plan.replan-failed']() : m['plan.redraft-failed']()}
        message={redraftProblem}
      />
    {/if}
  {/key}

  {#if week.redraft}
    <form
      method="POST"
      action="?/redraft"
      use:enhance={publish}
      class="flex flex-col gap-3 rounded-lg border p-4"
    >
      <p id="{week.id}-joined" class="wrap-break-word">{week.redraft.said}</p>
      <input type="hidden" name="week" value={week.redraft.week} />
      <Button type="submit" variant="outline" class="w-full" aria-describedby="{week.id}-joined">
        {alone ? m['plan.replan']() : m['plan.redraft']()}
      </Button>
    </form>
  {/if}

  {#if week.publish}
    <!-- A new summary for every attempt, so it takes the focus again. -->
    {#key attempt}
      {#if problem}
        <ErrorSummary heading={m['plan.publish-failed']()} message={problem} />
      {/if}
    {/key}
    <form method="POST" action="?/publish" use:enhance={publish}>
      <input type="hidden" name="week" value={week.publish.week} />
      <input type="hidden" name="version" value={week.publish.version} />
      <Button type="submit" class="w-full" aria-describedby={week.id}>{m['plan.publish']()}</Button>
    </form>
  {/if}
  <p role="status" class="wrap-break-word empty:hidden">{status}</p>
</div>

<!-- The reader's own beside everyone else's where there is room, each side going its own way down, so
     that opening a list moves nothing on the other side. -->
<div
  class="flex flex-col gap-4 @min-[44rem]:grid @min-[44rem]:grid-cols-2 @min-[44rem]:items-start @min-[44rem]:gap-6 @min-[70rem]:grid-cols-3"
>
  <div class="flex min-w-0 flex-col gap-4">
    {#if week.unassigned.length > 0}
      <!-- Never folded: a head has something to do about them. -->
      <section aria-labelledby="{week.id}-unassigned" class="flex flex-col gap-2">
        <h3 id="{week.id}-unassigned" class="font-semibold">{m['plan.unassigned']()}</h3>
        <p>{m['plan.unassigned-intro']()}</p>
        {#if week.unassigned.some(({ check }) => check?.action === 'complete')}
          <p>{m['plan.unassigned-done']({ done: m['plan.done-button']() })}</p>
        {/if}
        <ul aria-labelledby="{week.id}-unassigned" class="flex flex-col divide-y rounded-lg border">
          {#each week.unassigned as item (item.id)}
            <PlanItem {item} {submit} {takeBack} {skipFeedback} handle={handleOf(item)} />
          {/each}
        </ul>
      </section>
    {/if}
    {@render lists(week.members.filter(({ yours }) => yours))}
  </div>
  <div
    class="flex min-w-0 flex-col gap-4 @min-[70rem]:col-span-2 @min-[70rem]:grid @min-[70rem]:grid-cols-2 @min-[70rem]:items-start @min-[70rem]:gap-6"
  >
    {@render lists(week.members.filter(({ yours }) => !yours))}
  </div>
</div>

{#if week.alsoDone.length > 0}
  <AlsoDone id={week.id} items={week.alsoDone} {submit} after={week.id} />
{/if}

{#snippet lists(members: ShownMember[])}
  {#each members as member (member.id)}
    <!-- While a task is dragged, a dashed line marks who can get it, and a solid one who will. A
         folded list takes it as well as an open one. -->
    <section
      {@attach dragging?.target(week.id, member.id)}
      aria-labelledby="{week.id}-{member.id}"
      class={[
        'min-w-0 rounded-lg border',
        dragging?.takes(week.id, member.id) && [
          'outline-offset-4',
          dragging.isOver(week.id, member.id)
            ? 'outline-3 outline-primary'
            : 'outline-2 outline-input outline-dashed',
        ],
      ]}
    >
      <PlanMember
        {member}
        id="{week.id}-{member.id}"
        {submit}
        {takeBack}
        {skipFeedback}
        {handleOf}
      />
    </section>
  {/each}
{/snippet}
