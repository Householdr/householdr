<script lang="ts">
  import type { SubmitFunction } from '$app/forms';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import Icon from '#lib/components/Icon.svelte';
  import RowFace from '#lib/components/RowFace.svelte';
  import { Label } from '#lib/components/ui/label/index.js';
  import { NativeSelect, NativeSelectOption } from '#lib/components/ui/native-select/index.js';
  import PastDay from '#lib/components/PastDay.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { skippedName, type ShownItem } from '#lib/hooks/use-plan.svelte.js';
  import caretDown from '#lib/icons/caret-down.js';
  import caretRight from '#lib/icons/caret-right.js';
  import { m } from '#lib/paraglide/messages.js';
  import { untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';

  /**
   * A task in a week's plan, on two short lines: its name, and when it is and its points for the
   * reader. The reader's own has a box in front that ticks it done with one tap, or unticks it to undo
   * it. It opens in place for why it went to whoever has it (ADR-0007 §5) and for what else can be done
   * with it, one form at a time (ADR-0049 §3): choosing who did it (ADR-0006 §4), giving it to someone
   * else, for a head (ADR-0006 §2–§3), and offering it in a swap (ADR-0002 §5). Once done, who did it
   * takes the place of when it was, and what someone else changes keeps its room until the reader opens
   * or closes the task, so that it moves nothing under their finger (UI-12). What else someone has to
   * know stays in sight under it, such as that it isn't sent yet. In a draft, a head can drag it by its dots too.
   */
  let {
    item,
    submit,
    takeBack,
    skipFeedback,
    handle,
    whyInSight = false,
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
    /** Whether its reason is something to act on, as of a task nobody has, and so never folded. */
    whyInSight?: boolean;
  } = $props();

  const { key } = $derived(item);
  /** The item whose choices and lines are there, and whether it was open then. */
  let kept = untrack(() => item);
  let keptOpened = false;
  /**
   * What is below its two lines: of the item as it is, or as it was before someone else marked it done
   * or undid it. That is hidden then, and only keeps its room.
   */
  const below = $derived.by(() => {
    const others = Boolean(kept.done) !== Boolean(item.done) && !item.byReader && !kept.waiting;
    const inSight = opened || (kept.mine && kept.done?.waits);
    if (!others || !inSight || opened !== keptOpened) {
      kept = item;
      keptOpened = opened;
    }
    return kept;
  });
  const held = $derived(below === item ? undefined : 'invisible');
  let hasWaited = false;
  let waitedOpened = false;
  /** Whether a head approved it since, so that the line that it waits only keeps its room, as above. */
  const approved = $derived.by(() => {
    if (opened !== waitedOpened || (!item.done && item.byReader)) hasWaited = false;
    waitedOpened = opened;
    if (item.done?.waits) hasWaited = true;
    return hasWaited && below.done !== null && !below.done.waits;
  });
  const { complete, move, swap } = $derived(below);
  const hasChoices = $derived(Boolean(complete ?? move ?? swap));
  // Whether each choice is open: when it has something to say, and as its reader leaves it. Only a
  // change of the first closes or opens it for them, not every load of the plan (ADR-0019 §4). Once
  // done its choices are gone, so all are closed again when that is undone.
  const choiceProblem = $derived(Boolean(complete?.problem));
  let choosing = $derived(hasChoices && choiceProblem);
  const moveWarning = $derived(Boolean(move?.warning));
  let moving = $derived(hasChoices && moveWarning);
  /** Whether undoing it is a button of its own, as its box doesn't do it. */
  const undo = $derived(below.check || !submit ? null : below.done?.undo);
  /** Whether it has anything to open: alone, a task has neither a reason nor a choice. */
  const opens = $derived(
    [item, below].some(
      ({ why, done, check, complete, move, swap }) =>
        (why && !whyInSight) ||
        done?.loggedBy ||
        (submit && (complete ?? move ?? swap ?? (!check && done?.undo))),
    ),
  );
  // Never closed by its being done, which someone else may do while it is read.
  const startsOpen = untrack(() => item.startsOpen);
  // Beside its time, which may take another line, so only as the plan is opened, and then with its room.
  const startsOver = untrack(() => item.over);
  // On its own, so that a load of the plan that changes nothing of it closes nothing.
  const asks = $derived(Boolean(item.complete?.problem ?? item.move?.warning));
  let opened = $derived(startsOpen || asks);
  /** What says who did it, as one text. */
  const doneText = $derived(
    item.done && `${item.done.said.before}${item.done.said.day.said}${item.done.said.after}`,
  );
  /** What its choices share, so that opening one closes the others; not while one has a problem. */
  const oneAtATime = $derived(choiceProblem || moveWarning ? undefined : `${key}-choice`);
  /** What opens them. */
  const choices = $derived([`${key}-choices`]);
  /** Once it is done: the box, Undo, or the task. Once undone: the box, or the choices. */
  const afterDone = $derived([`${key}-check`, `${key}-undo`, ...choices, `${key}-done`]);
  const afterUndo = $derived([`${key}-check`, ...choices]);
  /** Once moved, it is under its new member, with the choices closed again. */
  const afterMove = $derived(choices);
  /** Once offered, what says so, or the choices if it was answered at once. */
  const afterSwap = $derived([`${key}-offered`, ...choices]);
</script>

<li data-row class="@container/row flex flex-wrap items-start gap-x-2">
  {#if item.check && submit}
    {@const check = item.check}
    <form
      method="POST"
      action={check.action === 'undo' ? '?/undo' : check.doer ? '?/completeBy' : '?/complete'}
      data-send-anyway={check.action === 'undo' ? undefined : ''}
      use:enhance={submit(...(check.action === 'undo' ? afterUndo : afterDone))}
      class="-ms-3"
    >
      <input type="hidden" name="occurrence" value={item.occurrence} />
      {#if check.completion}
        <input type="hidden" name="completion" value={check.completion} />
      {:else if check.doer}
        <input type="hidden" name="doer" value={check.doer} />
      {/if}
      <!--
        A button announced as a checkbox, as a native one can't send its form without JavaScript
        (CODE-13, UI-5). As high as the row's two lines, for a thumb (UI-8). Disabled when the reader
        may not undo it.
      -->
      <button
        id="{key}-check"
        type="submit"
        role="checkbox"
        aria-checked={check.checked}
        aria-label={check.label}
        disabled={check.action === null}
        class="flex h-14 w-12 cursor-pointer items-center justify-center rounded-md focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-hidden disabled:cursor-default disabled:opacity-70"
      >
        <span
          aria-hidden="true"
          class={[
            'flex size-6 items-center justify-center rounded-md border-2',
            check.checked ? 'border-primary bg-primary text-primary-foreground' : 'border-input',
          ]}
        >
          {#if check.checked}
            <svg
              viewBox="0 0 16 16"
              class="size-4"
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

  <!-- Below the box with large text on a phone, as the text needs the room (UI-16). -->
  <div class="relative flex min-w-0 flex-1 flex-col @max-[14rem]/row:basis-full">
    {#if opens}
      <details bind:open={opened} data-list class="group/opening">
        <summary
          id="{key}-choices"
          class="group/row flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-md py-2 [&::-webkit-details-marker]:hidden"
        >
          <RowFace text={item.task} detail={line} />
          <Icon
            path={caretDown}
            class="size-4 text-muted-foreground group-open/opening:rotate-180"
          />
        </summary>
        <div class="flex flex-col gap-1 pb-3">
          {#if below.done}
            <div
              class={['flex flex-col gap-1 text-sm wrap-break-word text-muted-foreground', held]}
            >
              {@render detail()}
              {#if below.loggedByOther}
                <p>{@render said(below.done)}</p>
              {:else if below.done.loggedBy}
                <p>{below.done.loggedBy}</p>
              {/if}
              {#if (below.done.waits || approved) && !item.mine}{@render waits()}{/if}
            </div>
          {/if}
          {#if item.why && !whyInSight}
            <p class="text-sm wrap-break-word">
              <span class="sr-only">{m['plan.why']()}</span>
              {item.why}
            </p>
          {/if}
          {#if submit && hasChoices}
            <div class={['flex flex-col print:hidden', held]}>{@render folded(submit)}</div>
          {/if}
          {#if undo && submit}
            <form
              method="POST"
              action="?/undo"
              use:enhance={submit(...afterUndo)}
              class={['print:hidden', held]}
            >
              <input type="hidden" name="occurrence" value={item.occurrence} />
              <input type="hidden" name="completion" value={undo.completion} />
              <Button id="{key}-undo" type="submit" variant="outline" aria-label={undo.label}>
                {m['plan.undo']()}
              </Button>
            </form>
          {/if}
        </div>
      </details>
      {#if item.done && !item.loggedByOther}
        <!-- Over the room for it in what opens the task, in which its day couldn't be a button. -->
        <div
          class="pointer-events-none absolute inset-x-0 top-0 flex min-h-14 items-center gap-3 py-2"
        >
          <div class="flex min-w-0 grow flex-col wrap-anywhere">
            <span class="invisible before:content-[attr(data-text)]" data-text={item.task}></span>
            <p class="text-sm">{@render said(item.done)}</p>
          </div>
          <span class="size-4 shrink-0"></span>
        </div>
      {/if}
    {:else}
      <div
        id="{key}-done"
        tabindex="-1"
        class="flex min-h-14 items-center rounded-md py-2 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-hidden"
      >
        <RowFace text={item.task} detail={item.done ? doneHere : detail} />
      </div>
    {/if}

    {#if (whyInSight && below.why) || (below.over && !opens) || ((below.done?.waits || approved) && item.mine) || below.waiting || below.feedback || below.offered}
      <div class="flex flex-col gap-1 pb-3">{@render inSight()}</div>
    {/if}
  </div>

  {#if handle}
    <!-- For a mouse only; every other way in is “Move to someone else” in the row (UI-7, UI-11). -->
    <span
      {@attach handle}
      draggable="true"
      aria-hidden="true"
      data-drag
      class="-me-3 flex h-14 w-11 shrink-0 cursor-grab items-center justify-center text-muted-foreground"
    >
      <svg viewBox="0 0 16 16" class="size-5" fill="currentColor">
        {#each [4, 8, 12] as y (y)}
          <circle cx="5.5" cy={y} r="1.25" />
          <circle cx="10.5" cy={y} r="1.25" />
        {/each}
      </svg>
    </span>
  {/if}
</li>

{#snippet said({ said }: NonNullable<ShownItem['done']>)}
  <!-- The day only for others, the time too for those it credits (ADR-0018 §3). -->
  {said.before}<span class="pointer-events-auto"><PastDay {...said.day} /></span>{said.after}
{/snippet}

{#snippet doneHere()}
  {#if item.done}<span class="text-foreground">{@render said(item.done)}</span>{/if}
{/snippet}

<!-- What it says in one line. When it is stays under what takes its place, so that has as much room. -->
{#snippet line()}
  <span class="grid *:col-start-1 *:row-start-1">
    <span class={['min-h-5', item.done && 'invisible']}>
      {@render detail(true)}
    </span>
    {#if item.done && item.loggedByOther}
      <span class="text-foreground">{item.done.loggedBy}</span>
    {:else if item.done}
      <!-- As much room as what says who did it needs, which stands over it. -->
      <span class="invisible before:content-[attr(data-text)]" data-text={doneText}></span>
    {/if}
  </span>
{/snippet}

{#snippet waits()}
  <!-- Only for the child who did it, and heads who can approve it (ADR-0006 §4). -->
  {#if held || approved}
    <!-- Only its room, as it says so no longer. -->
    <p class="invisible text-sm before:content-[attr(data-text)]" data-text={m['plan.waits']()}></p>
  {:else}
    <p class="text-sm wrap-break-word">{m['plan.waits']()}</p>
  {/if}
{/snippet}

{#snippet detail(saysOver = false)}
  <span class="flex flex-wrap items-center gap-x-2 gap-y-1">
    {#if item.by}
      <span class="rounded-sm bg-accent px-1.5 text-accent-foreground">{item.by}</span>
    {/if}
    {#if item.when}<span>{item.when}</span>{/if}
    {#if item.today}
      <strong class="rounded-sm border px-1.5 text-foreground">{m['past.today']()}</strong>
    {/if}
    {#if item.when && item.points}<span aria-hidden="true">·</span>{/if}
    {#if item.points}<span>{item.points}</span>{/if}
    {#if saysOver && startsOver}
      {#if item.over}
        <span class="text-foreground">{item.over}</span>
      {:else}
        <!-- Only its room, also when the task got more time. -->
        <span class="invisible before:content-[attr(data-text)]" data-text={startsOver}></span>
      {/if}
    {/if}
  </span>
{/snippet}

{#snippet inSight()}
  {#if whyInSight && below.why}
    <p class="text-sm wrap-break-word">
      <span class="sr-only">{m['plan.why']()}</span>
      {below.why}
    </p>
  {/if}
  {#if below.over && !opens}
    <p class="text-sm wrap-break-word">{below.over}</p>
  {/if}

  {#if (below.done?.waits || approved) && item.mine}
    {@render waits()}
  {/if}

  {#if below.waiting}
    <p class="font-medium wrap-break-word">{below.waiting.said}</p>
    {#if below.waiting.undo}
      <Button
        id="{key}-undo"
        type="button"
        variant="outline"
        class="self-start"
        aria-label={below.waiting.undo}
        onclick={() => takeBack(item.occurrence, ...afterUndo, `${key}-undo`, `${key}-done`)}
      >
        {m['plan.undo']()}
      </Button>
    {/if}
  {/if}

  {#if below.feedback && submit}
    {@const { completion, question } = below.feedback}
    <!-- Optional, and only right after doing it: it is gone once the page is opened again
         (ADR-0003 §3b). -->
    <div
      role="group"
      aria-labelledby="{key}-feedback"
      class={['flex flex-col gap-2 print:hidden', held]}
    >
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
        <input type="hidden" name={skippedName} value={item.occurrence} />
        <Button type="submit" variant="ghost">{m['plan.feedback-skip']()}</Button>
      </form>
    </div>
  {/if}

  {#if below.offered}
    <p id="{key}-offered" tabindex="-1" class={['font-medium wrap-break-word', held]}>
      {below.offered}
    </p>
  {/if}
{/snippet}

{#snippet folded(submit: (...targets: string[]) => SubmitFunction)}
  {#if complete}
    <!-- Open when the choice needs changing, so the problem shows next to it (UI-10). -->
    <details bind:open={choosing} name={oneAtATime} class="group/choice">
      {@render opener(complete.summary)}
      <form
        method="POST"
        action="?/completeBy"
        data-send-anyway
        use:enhance={submit(...afterDone)}
        class="flex flex-col gap-4 pt-2 pb-4"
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
        <Button type="submit" variant="outline" class="wide-on-phone" aria-label={complete.label}>
          {m['plan.mark-done-button']()}
        </Button>
      </form>
    </details>
  {/if}

  {#if move}
    {@const { warning } = move}
    <!-- Open with the warning, so going ahead is next to it (UI-10). -->
    <details bind:open={moving} name={oneAtATime} class="group/choice">
      {@render opener(m['plan.move']())}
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
            class="wide-on-phone"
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
        class="flex flex-col gap-4 pt-2 pb-4"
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
        <Button type="submit" variant="outline" class="wide-on-phone" aria-label={move.label}>
          {m['plan.move-button']()}
        </Button>
      </form>
    </details>
  {/if}

  {#if swap}
    <details name={oneAtATime} class="group/choice">
      {@render opener(m['plan.swap']())}
      <!-- Without JavaScript, the page that answers opens at the task, once it is offered. -->
      <form
        method="POST"
        action="?/propose#{key}-offered"
        use:enhance={submit(...afterSwap)}
        class="flex flex-col gap-4 pt-2 pb-4"
      >
        <input type="hidden" name="occurrence" value={item.occurrence} />
        <input type="hidden" name="give" value={item.id} />
        <input type="hidden" name="from" value={swap.from} />
        <div class="flex flex-col gap-2">
          <Label for="{key}-swap-choice">{m['plan.swap-with']()}</Label>
          <NativeSelect id="{key}-swap-choice" name="choice" required choose={m['form.choose']()}>
            {#each swap.members as member (member.id)}
              <optgroup label={member.name}>
                {#each member.choices as choice (choice.value)}
                  <NativeSelectOption value={choice.value}>{choice.label}</NativeSelectOption>
                {/each}
              </optgroup>
            {/each}
          </NativeSelect>
        </div>
        <Button type="submit" variant="outline" class="wide-on-phone" aria-label={swap.label}>
          {m['plan.swap-button']()}
        </Button>
      </form>
    </details>
  {/if}
{/snippet}

{#snippet opener(text: string)}
  <summary
    class="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium wrap-break-word text-link [&::-webkit-details-marker]:hidden"
  >
    <Icon
      path={caretRight}
      class="size-4 group-open/choice:rotate-90 rtl:-scale-x-100 rtl:group-open/choice:-rotate-90"
    />
    <span class="min-w-0 hover:underline">{text}</span>
  </summary>
{/snippet}
