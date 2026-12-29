<script lang="ts">
  import type { SubmitFunction } from '$app/forms';
  import AlsoDone from '#lib/components/AlsoDone.svelte';
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import PlanItem from '#lib/components/PlanItem.svelte';
  import PlanMember from '#lib/components/PlanMember.svelte';
  import PlanOwn from '#lib/components/PlanOwn.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import type { ShownItem, ShownMember, ShownWeek } from '#lib/hooks/use-plan.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { TaskDrag } from '#lib/task-drag.svelte.js';

  /**
   * One week's plan: the reader's own tasks, then everyone else's (ADR-0049 §3), and for heads, a
   * draft's note, what nobody could take, and publishing it early (ADR-0006 §2), or drafting it
   * again for those who joined after it was made (ADR-0002 §1, clarification). In a draft, a head
   * with a mouse can drag a task to another member's list.
   */
  let {
    week,
    alone,
    status,
    quiet,
    problem,
    redraftProblem,
    taskProblem,
    attempt,
    publish,
    submit,
    takeBack,
    skipFeedback,
    drag,
    heading = $bindable(),
  }: {
    week: ShownWeek;
    /** Whether it is of a household of one, with nobody to divide with (ADR-0036 §2–§3). */
    alone: boolean;
    /** What publishing it, or marking one of its tasks done or undoing it, did (UI-12). */
    status: string;
    /** Whether `status` shows in a task itself, and so is only for a screen reader. */
    quiet: boolean;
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
    /** Dragging a draft's tasks to other members, for whoever has a mouse, once its code is there. */
    drag: TaskDrag | undefined;
    /** The week's heading, which takes the focus once publishing takes its button with it. */
    heading?: HTMLElement;
  } = $props();

  const dragging = $derived(week.draft === null ? undefined : drag);
  /** What `item` is dragged by, for a head who may move it. */
  const handleOf = (item: ShownItem) => (item.move ? dragging?.handle(week.id, item) : undefined);
  /**
   * While a task is dragged, a dashed line marks who can get it, and a solid one who will. A folded list
   * takes it as well as an open one.
   */
  const outline = ({ id }: ShownMember) =>
    dragging?.takes(week.id, id) && [
      'rounded-md outline-offset-2',
      dragging.isOver(week.id, id)
        ? 'outline-3 outline-primary'
        : 'outline-2 outline-input outline-dashed',
    ];
</script>

<div class="flex max-w-120 flex-col gap-4">
  <h2 id={week.id} tabindex="-1" bind:this={heading} class="text-xl font-semibold wrap-break-word">
    {week.heading}<span class="text-base font-normal text-muted-foreground">{week.days}</span>
  </h2>

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key attempt}
    {#if taskProblem}
      <ErrorSummary {...taskProblem} />
    {/if}
  {/key}

  {#if week.draft}
    <Card class="gap-2">
      <p>{week.draft}</p>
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
    </Card>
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
    <Card>
      <form method="POST" action="?/redraft" use:enhance={publish} class="flex flex-col gap-3">
        <p id="{week.id}-joined" class="wrap-break-word">{week.redraft.said}</p>
        <input type="hidden" name="week" value={week.redraft.week} />
        <Button
          type="submit"
          variant="outline"
          class="wide-on-phone"
          aria-describedby="{week.id}-joined"
        >
          {alone ? m['plan.replan']() : m['plan.redraft']()}
        </Button>
      </form>
    </Card>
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
      <Button type="submit" class="wide-on-phone" aria-describedby={week.id}>
        {m['plan.publish']()}
      </Button>
    </form>
  {/if}
  <p role="status" class={['wrap-break-word empty:hidden', quiet && 'sr-only']}>{status}</p>
</div>

<!-- The reader's own beside everyone else's where there is room, each side going its own way down, so
     that opening a list moves nothing on the other side. -->
<div
  class={[
    'flex flex-col gap-4',
    week.others.length > 0 &&
      '@min-[44rem]:grid @min-[44rem]:grid-cols-[5fr_4fr] @min-[44rem]:items-start',
  ]}
>
  <div class="flex min-w-0 flex-col gap-4">
    {#if week.unassigned.length > 0}
      <!-- Never folded: a head has something to do about them. -->
      <Card as="section" aria-labelledby="{week.id}-unassigned" class="gap-2">
        <h3 id="{week.id}-unassigned" class="font-semibold">{m['plan.unassigned']()}</h3>
        <p class="text-sm">{week.unassignedIntro}</p>
        {#if week.unassigned.some(({ check }) => check?.action === 'complete')}
          <p class="text-sm">{m['plan.unassigned-done']()}</p>
        {/if}
        <ul aria-labelledby="{week.id}-unassigned" class="rows">
          {#each week.unassigned as item (item.id)}
            <PlanItem
              {item}
              whyInSight
              {submit}
              {takeBack}
              {skipFeedback}
              handle={handleOf(item)}
            />
          {/each}
        </ul>
      </Card>
    {/if}
    {#if week.own}
      <section
        {@attach dragging?.target(week.id, week.own.id)}
        aria-label={week.own.heading}
        class={['min-w-0 card px-4 pt-4 pb-2 sm:px-6', outline(week.own)]}
      >
        <PlanOwn own={week.own} id="{week.id}-own" {submit} {takeBack} {skipFeedback} {handleOf} />
      </section>
    {/if}
  </div>
  {#if week.others.length > 0}
    <Card as="section" aria-labelledby="{week.id}-others" class="gap-1 pb-2 sm:pb-3">
      <h3 id="{week.id}-others" class="font-semibold">{m['plan.group-others']()}</h3>
      <div class="flex flex-col divide-y">
        {#each week.others as member (member.id)}
          <section
            {@attach dragging?.target(week.id, member.id)}
            aria-label={member.heading}
            class={['@container/row min-w-0', outline(member)]}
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
      </div>
    </Card>
  {/if}
</div>

{#if week.alsoDone.length > 0}
  <AlsoDone id={week.id} items={week.alsoDone} {submit} after={week.id} />
{/if}
