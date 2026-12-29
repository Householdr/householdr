<script lang="ts">
  import type { SubmitFunction } from '$app/forms';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Label } from '#lib/components/ui/label/index.js';
  import { NativeSelect, NativeSelectOption } from '#lib/components/ui/native-select/index.js';
  import PastDay from '#lib/components/PastDay.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import type { ShownItem } from '#lib/hooks/use-plan.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { Attachment } from 'svelte/attachments';

  /**
   * A task in a week's plan: its day, its points for the reader, and why (ADR-0007 §5); once done,
   * by whom, on which day, whether it waits for approval, and undoing it. The reader's own task has a
   * box at the end of its name that ticks it done with one tap, or unticks it to undo it. What else
   * can be done with it is folded, in one part when there is more than one: choosing who did it
   * (ADR-0006 §4), giving it to someone else, for a head (ADR-0006 §2–§3), and offering it in a swap
   * (ADR-0002 §5). In a draft, a head can drag it by its dots too.
   */
  let {
    item,
    submit,
    takeBack,
    skipFeedback,
    handle,
  }: {
    item: ShownItem;
    /**
     * How a form of the task is sent, then the focus moved to the first of the controls named
     * that is there once it went through (UI-7).
     */
    submit?: (...targets: string[]) => SubmitFunction;
    /** Takes back that `occurrence` was marked done without a connection, then moves the focus. */
    takeBack: (occurrence: string, ...targets: string[]) => Promise<void>;
    /** Takes away the question how it was, then moves the focus as `submit` does (UI-7). */
    skipFeedback?: (completion: string, ...targets: string[]) => void;
    /** What makes the dots drag it, while it can be dragged. */
    handle?: Attachment<HTMLElement> | undefined;
  } = $props();

  const { key } = $derived(item);
  // Whether each choice is open: when it has something to say, and as its reader leaves it. Only a
  // change of the first closes or opens it for them, not every load of the plan (ADR-0019 §4).
  const choiceProblem = $derived(Boolean(item.complete?.problem));
  let choosing = $derived(choiceProblem);
  const moveWarning = $derived(Boolean(item.move?.warning));
  let moving = $derived(moveWarning);
  const { complete, move, swap } = $derived(item);
  /** Whether there is more than one such choice, so that they are folded together. */
  const several = $derived([complete, move, swap].filter(Boolean).length > 1);
  // Once done it is gone, so it is closed again when that is undone.
  let opened = $derived(several && (choiceProblem || moveWarning));
  /** What opens them, whichever there are. */
  const choices = $derived([
    `${key}-choices`,
    `${key}-summary`,
    `${key}-move-summary`,
    `${key}-swap-summary`,
  ]);
  /** Once it is done: the box, Undo, or what says who did it. Once undone: the box, or the choices. */
  const afterDone = $derived([`${key}-check`, `${key}-undo`, `${key}-done`]);
  const afterUndo = $derived([`${key}-check`, ...choices]);
  /** Once moved, it is under its new member, with the choices closed again. */
  const afterMove = $derived(choices);
  /** Once offered, what says so, or the choices if it was answered at once. */
  const afterSwap = $derived([`${key}-offered`, ...choices]);
</script>

<li class="@container flex flex-col px-4 pt-2 pb-1">
  <!-- Side by side only where there is room: with large text on a small screen, the button goes below
       the name (UI-16). -->
  <div
    class="flex flex-col @min-[14rem]:flex-row @min-[14rem]:items-start @min-[14rem]:justify-between @min-[14rem]:gap-3"
  >
    <div class="flex min-w-0 flex-col">
      <span class="font-medium wrap-break-word">{item.task}</span>
      <!-- On one line where they fit; each says what it is without its label. -->
      <dl class="flex flex-wrap gap-x-3 text-sm">
        <div>
          <dt class="sr-only">{m['plan.day']()}</dt>
          <dd>
            {#if item.anyDay}
              {item.day}
            {:else}
              <time datetime={item.date}>{item.day}</time>
              {#if !item.times}{@render today()}{/if}
            {/if}
          </dd>
        </div>
        {#if item.times}
          <!-- Set times, which everyone sees (ADR-0004 §4, ADR-0018 §3). -->
          <div>
            <dt class="sr-only">{m['plan.times-label']()}</dt>
            <dd>
              {m['plan.times'](item.times)}
              {@render today()}
            </dd>
          </div>
        {/if}
        {#if item.points !== null}
          <div>
            <dt class="sr-only">{m['plan.points-label']()}</dt>
            <dd>{item.points}</dd>
          </div>
        {/if}
      </dl>
    </div>
    {#if item.check && submit}
      {@const check = item.check}
      <form
        method="POST"
        action={check.action === 'undo' ? '?/undo' : check.doer ? '?/completeBy' : '?/complete'}
        data-send-anyway={check.action === 'undo' ? undefined : ''}
        use:enhance={submit(...(check.action === 'undo' ? afterUndo : afterDone))}
      >
        <input type="hidden" name="occurrence" value={item.occurrence} />
        {#if check.completion}
          <input type="hidden" name="completion" value={check.completion} />
        {:else if check.doer}
          <input type="hidden" name="doer" value={check.doer} />
        {/if}
        <!--
          A button announced as a checkbox, as a native one can't send its form without JavaScript
          (CODE-13, UI-5); its visible "Done" starts its name (UI-10). At the end of the line, the
          left in a right-to-left language (UI-17), and 44 px square at least (UI-8). Disabled when
          the reader may not undo it.
        -->
        <button
          id="{key}-check"
          type="submit"
          role="checkbox"
          aria-checked={check.checked}
          aria-label={check.label}
          disabled={check.action === null}
          class="-ms-2 flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-sm focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-hidden disabled:cursor-default disabled:opacity-70 @min-[14rem]:ms-0 @min-[14rem]:-me-2"
        >
          {m['plan.done-button']()}
          <span
            aria-hidden="true"
            class={[
              'flex size-5 items-center justify-center rounded border-2',
              check.checked ? 'border-primary bg-primary text-primary-foreground' : 'border-input',
            ]}
          >
            {#if check.checked}
              <svg
                viewBox="0 0 16 16"
                class="size-3.5"
                fill="none"
                stroke="currentColor"
                stroke-width="2.5"
              >
                <path d="M3 8.5l3.5 3.5L13 4.5" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            {/if}
          </span>
        </button>
      </form>
    {/if}
    {#if handle}
      <!-- For a mouse only; every other way in is “Move to someone else” below (UI-7, UI-11). -->
      <span
        {@attach handle}
        draggable="true"
        aria-hidden="true"
        data-drag
        class="-ms-3 flex size-11 shrink-0 cursor-grab items-center justify-center text-muted-foreground @min-[14rem]:ms-0 @min-[14rem]:-me-2"
      >
        <svg viewBox="0 0 16 16" class="size-5" fill="currentColor">
          {#each [4, 8, 12] as y (y)}
            <circle cx="5.5" cy={y} r="1.25" />
            <circle cx="10.5" cy={y} r="1.25" />
          {/each}
        </svg>
      </span>
    {/if}
  </div>
  {#if item.why}
    <p class="pb-1 text-sm wrap-break-word text-muted-foreground">
      <span class="sr-only">{m['plan.why']()}</span>
      {item.why}
    </p>
  {/if}

  {#if item.over}
    <p class="pb-1 text-sm wrap-break-word">{item.over}</p>
  {/if}

  {#if item.done}
    <!-- The day only for others, the time too for those it credits (ADR-0018 §3). -->
    <p id="{key}-done" tabindex="-1" class="font-medium wrap-break-word">
      {item.done.said.before}<PastDay {...item.done.said.day} />{item.done.said.after}
    </p>
    {#if item.done.loggedBy}
      <p class="text-sm wrap-break-word text-muted-foreground">{item.done.loggedBy}</p>
    {/if}
    {#if item.done.waits}
      <!-- Only for the child who did it, and heads who can approve it (ADR-0006 §4). -->
      <p class="text-sm wrap-break-word">{m['plan.waits']()}</p>
    {/if}
    {#if item.done.undo && !item.check && submit}
      <form method="POST" action="?/undo" use:enhance={submit(...afterUndo)}>
        <input type="hidden" name="occurrence" value={item.occurrence} />
        <input type="hidden" name="completion" value={item.done.undo.completion} />
        <Button id="{key}-undo" type="submit" variant="outline" aria-label={item.done.undo.label}>
          {m['plan.undo']()}
        </Button>
      </form>
    {/if}
  {/if}

  {#if item.waiting}
    <p class="font-medium wrap-break-word">{item.waiting.said}</p>
    {#if item.waiting.undo}
      <Button
        id="{key}-undo"
        type="button"
        variant="outline"
        class="self-start"
        aria-label={item.waiting.undo}
        onclick={() => takeBack(item.occurrence, ...afterUndo, `${key}-undo`, `${key}-done`)}
      >
        {m['plan.undo']()}
      </Button>
    {/if}
  {/if}

  {#if item.feedback && submit}
    {@const { completion, question } = item.feedback}
    <!-- Optional, and only right after doing it: it is gone once the page is opened again
         (ADR-0003 §3b). -->
    <div role="group" aria-labelledby="{key}-feedback" class="flex flex-col gap-2">
      <p id="{key}-feedback" class="font-medium wrap-break-word">{question}</p>
      <p class="text-sm text-muted-foreground">{m['plan.feedback-private']()}</p>
      <form
        method="POST"
        action="?/feedback"
        use:enhance={submit(...afterDone)}
        class="flex flex-wrap gap-2"
      >
        <input type="hidden" name="occurrence" value={item.occurrence} />
        <input type="hidden" name="completion" value={completion} />
        <Button type="submit" name="answer" value="easier" variant="outline">
          {m['plan.feedback-easier']()}
        </Button>
        <Button type="submit" name="answer" value="about right" variant="outline">
          {m['plan.feedback-usual']()}
        </Button>
        <Button type="submit" name="answer" value="harder" variant="outline">
          {m['plan.feedback-harder']()}
        </Button>
      </form>
      <!-- Sends nothing: without JavaScript, it opens the plan again (CODE-13). -->
      <form
        method="GET"
        onsubmit={(event) => {
          if (!skipFeedback) return;
          event.preventDefault();
          skipFeedback(completion, ...afterDone);
        }}
      >
        <Button type="submit" variant="ghost">{m['plan.feedback-skip']()}</Button>
      </form>
    </div>
  {/if}

  {#if item.offered}
    <p id="{key}-offered" tabindex="-1" class="font-medium wrap-break-word">{item.offered}</p>
  {/if}

  {#if submit && several}
    <details bind:open={opened} class="print:hidden">
      <summary id="{key}-choices" class="min-h-11 cursor-pointer py-3 text-sm wrap-break-word">
        {item.choices}
      </summary>
      <div class="flex flex-col ps-3">
        {@render folded(submit)}
      </div>
    </details>
  {:else if submit}
    <div class="print:hidden">
      {@render folded(submit)}
    </div>
  {/if}
</li>

{#snippet today()}
  {#if item.forToday}
    <strong class="rounded border px-1.5">{m['past.today']()}</strong>
  {/if}
{/snippet}

{#snippet folded(submit: (...targets: string[]) => SubmitFunction)}
  {#if complete}
    <!-- Open when the choice needs changing, so the problem shows next to it (UI-10). -->
    <details bind:open={choosing}>
      <!-- Its own marker shows it opens, not leaves, and the padding makes it 44 px high (UI-8). -->
      <summary id="{key}-summary" class="min-h-11 cursor-pointer py-3 text-sm wrap-break-word">
        {complete.summary}
      </summary>
      <form
        method="POST"
        action="?/completeBy"
        data-send-anyway
        use:enhance={submit(...afterDone)}
        class="flex flex-col gap-4 pt-2"
      >
        <input type="hidden" name="occurrence" value={item.occurrence} />
        <fieldset
          id="{key}-who"
          tabindex="-1"
          aria-describedby={complete.problem ? `${key}-who-problem` : undefined}
          class="flex min-w-0 flex-col"
        >
          <legend class="mb-1 font-semibold">{m['plan.who']()}</legend>
          <FieldProblem id="{key}-who-problem" problem={complete.problem ?? undefined} />
          {#each complete.choices as choice (choice.id)}
            <!-- The label around the box makes the whole line its target (UI-8). -->
            <label class="flex min-h-11 items-center gap-3">
              <input
                type="checkbox"
                name="doer"
                value={choice.id}
                checked={choice.checked}
                class="size-5 shrink-0 accent-primary"
              />
              <span class="min-w-0 wrap-break-word">{choice.name}</span>
            </label>
          {/each}
        </fieldset>
        <Button type="submit" variant="outline" class="w-full" aria-label={complete.label}>
          {m['plan.mark-done-button']()}
        </Button>
      </form>
    </details>
  {/if}

  {#if move}
    {@const { warning } = move}
    <!-- Open with the warning, so going ahead is next to it (UI-10). -->
    <details bind:open={moving}>
      <!-- Its own marker shows it opens, not leaves, and the padding makes it 44 px high (UI-8). -->
      <summary id="{key}-move-summary" class="min-h-11 cursor-pointer py-3 text-sm wrap-break-word">
        {m['plan.move']()}
      </summary>
      {#if warning}
        <!-- A form of its own, so another choice below is checked again (ADR-0001 §7). -->
        <form
          method="POST"
          action="?/move"
          use:enhance={submit(...afterMove)}
          class="flex flex-col gap-3 pt-2 pb-4"
        >
          <p id="{key}-move-warning" class="wrap-break-word">{warning.said}</p>
          <input type="hidden" name="occurrence" value={item.occurrence} />
          <input type="hidden" name="assignment" value={item.id} />
          <input type="hidden" name="version" value={move.version} />
          <input type="hidden" name="member" value={warning.member} />
          <input type="hidden" name="despiteRule" value="true" />
          <Button
            id="{key}-move-anyway"
            type="submit"
            variant="outline"
            class="h-auto min-h-11 w-full wrap-anywhere whitespace-normal"
            aria-label={warning.label}
            aria-describedby="{key}-move-warning"
          >
            {warning.button}
          </Button>
        </form>
      {/if}
      <!-- Dropping the task on a member's list sends this form too (`taskDrag`). -->
      <form
        method="POST"
        action="?/move"
        data-move
        use:enhance={submit(...afterMove)}
        class="flex flex-col gap-4 pt-2"
      >
        <input type="hidden" name="occurrence" value={item.occurrence} />
        <input type="hidden" name="assignment" value={item.id} />
        <input type="hidden" name="version" value={move.version} />
        <fieldset class="flex min-w-0 flex-col">
          <legend class="mb-1 font-semibold">{m['plan.move-to']()}</legend>
          {#each move.choices as choice (choice.id)}
            <!-- The label around the button makes the whole line its target (UI-8). -->
            <label class="flex min-h-11 items-center gap-3">
              <input
                type="radio"
                name="member"
                value={choice.id}
                checked={choice.checked}
                required
                class="size-5 shrink-0 accent-primary"
              />
              <span class="min-w-0 wrap-break-word">{choice.name}</span>
            </label>
          {/each}
        </fieldset>
        <Button type="submit" variant="outline" class="w-full" aria-label={move.label}>
          {m['plan.move-button']()}
        </Button>
      </form>
    </details>
  {/if}

  {#if swap}
    <details>
      <!-- Its own marker shows it opens, not leaves, and the padding makes it 44 px high (UI-8). -->
      <summary id="{key}-swap-summary" class="min-h-11 cursor-pointer py-3 text-sm wrap-break-word">
        {m['plan.swap']()}
      </summary>
      <!-- Without JavaScript, the page that answers opens at the task, once it is offered. -->
      <form
        method="POST"
        action="?/propose#{key}-offered"
        use:enhance={submit(...afterSwap)}
        class="flex flex-col gap-4 pt-2"
      >
        <input type="hidden" name="occurrence" value={item.occurrence} />
        <input type="hidden" name="give" value={item.id} />
        <input type="hidden" name="from" value={swap.from} />
        <div class="flex flex-col gap-2">
          <Label for="{key}-swap-choice">{m['plan.swap-with']()}</Label>
          <NativeSelect
            id="{key}-swap-choice"
            name="choice"
            class="w-full"
            required
            choose={m['form.choose']()}
          >
            {#each swap.members as member (member.id)}
              <optgroup label={member.name}>
                {#each member.choices as choice (choice.value)}
                  <NativeSelectOption value={choice.value}>{choice.label}</NativeSelectOption>
                {/each}
              </optgroup>
            {/each}
          </NativeSelect>
        </div>
        <Button type="submit" variant="outline" class="w-full" aria-label={swap.label}>
          {m['plan.swap-button']()}
        </Button>
      </form>
    </details>
  {/if}
{/snippet}
