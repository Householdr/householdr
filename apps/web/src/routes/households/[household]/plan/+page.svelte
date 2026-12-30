<script lang="ts">
  import { resolve } from '$app/paths';
  import { afterNavigate } from '$app/navigation';
  import { page } from '$app/state';
  import { signInFor } from '#lib/after-sign-in.js';
  import Add from '#lib/components/Add.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import Row from '#lib/components/Row.svelte';
  import calendarDots from '#lib/icons/calendar-dots.js';
  import calendarPlus from '#lib/icons/calendar-plus.js';
  import listChecks from '#lib/icons/list-checks.js';
  import notePencil from '#lib/icons/note-pencil.js';
  import pushPin from '#lib/icons/push-pin.js';
  import usersThree from '#lib/icons/users-three.js';
  import Card from '#lib/components/Card.svelte';
  import DatesRunOut from '#lib/components/DatesRunOut.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import PlanWeek from '#lib/components/PlanWeek.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useOfflineCompletions } from '#lib/hooks/use-offline-completions.svelte.js';
  import { usePlan } from '#lib/hooks/use-plan.svelte.js';
  import { useTaskDrag } from '#lib/hooks/use-task-drag.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { untrack } from 'svelte';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();

  const plan = usePlan(
    () => data,
    () => form,
    useOfflineCompletions(
      () => data,
      () => params.household,
    ),
  );
  const drag = useTaskDrag();

  /**
   * What is above the lists for a while only, as it is now. Once the plan is open nothing comes or goes
   * there with what someone else does, so that no task moves under a finger (UI-12); but swaps do, as
   * they wait for an answer.
   */
  const aboveNow = () => ({
    waits: data.mayPublish && plan.waits,
    nextDraft: plan.nextDraft,
    runOut: data.runOut,
  });
  let above = $state.raw(untrack(aboveNow));
  afterNavigate(({ from, to }) => {
    if (from?.url.pathname !== to?.url.pathname) above = aboveNow();
  });
  // The reader published next week's draft themselves.
  $effect(() => {
    if (form?.published && form.week === data.nextWeek?.start)
      above = { ...untrack(() => above), nextDraft: undefined };
  });
  /** Each week's heading, which takes the focus once publishing takes its button with it. */
  const headings = $state<Record<string, HTMLElement | undefined>>({});

  /**
   * What publishing `week`, drafting it again, or marking one of its tasks done or undoing it, did
   * (UI-12).
   */
  const statusOf = (week: string) => {
    if (form?.week === week && form.published) return m['plan.published']();
    if (form?.week === week && form.redrafted) {
      return data.alone ? m['plan.replanned']() : m['plan.redrafted']();
    }
    return plan.statusOf(week);
  };

  /** Why publishing `week` didn't go through, in words (CODE-13). */
  const problemOf = (week: string) => {
    if (form?.week !== week || !form.problem || form.problem === 'redraft-gone') return '';
    return form.problem === 'conflict' ? m['plan.changed']() : m['plan.gone']();
  };

  /** Why drafting `week` again didn't go through, in words (CODE-13). */
  const redraftProblemOf = (week: string) => {
    if (form?.week !== week || form.problem !== 'redraft-gone') return '';
    return data.alone ? m['plan.replan-gone']() : m['plan.redraft-gone']();
  };

  const choices = $derived([
    // A task of a later week, done now (ADR-0002 §4, clarification).
    ...(plan.weeks.length > 0
      ? [
          {
            href: resolve('/households/[household]/plan/ahead', params),
            text: m['ahead.title'](),
            detail: m['plan.add-ahead-detail'](),
            icon: calendarPlus,
          },
        ]
      : []),
    // Work that no plan has, which only counts beside someone else (ADR-0036 §2).
    ...(plan.weeks.length > 0 && !data.alone
      ? [
          {
            href: resolve('/households/[household]/plan/extra', params),
            text: m['extra.title'](),
            detail: m['plan.add-extra-detail'](),
            icon: notePencil,
          },
        ]
      : []),
    // To its own page, which starts on today, so on this week (ADR-0006 §3).
    ...(data.mayAddOneOffs
      ? [
          {
            href: resolve('/households/[household]/tasks/one-off/new', params),
            text: m['plan.add-one-off'](),
            icon: pushPin,
          },
        ]
      : []),
  ]);
</script>

<svelte:head>
  <title>{m['plan.page-title']({ household: data.household })}</title>
</svelte:head>

<main data-unsent={plan.unsent ? '' : undefined} class="page">
  <PageHeader title={m['plan.title']()}>
    <!-- Outlined while “Publish now” is there, so the page has one main button. -->
    {#snippet actions()}
      <Add {choices} variant={plan.weeks.some(({ publish }) => publish) ? 'outline' : 'default'} />
    {/snippet}
  </PageHeader>

  {#if data.mayChangeChild || above.waits || above.nextDraft}
    <!-- What waits for the reader, and what children who share a device do every day (ADR-0049 §8). -->
    <Card>
      <ul class="rows">
        {#if data.mayChangeChild}
          <Row href={resolve('/change-child')} text={m['change-child.title']()} icon={usersThree} />
        {/if}
        <!-- For a head who can approve what children did, while some of it waits (ADR-0006 §4). -->
        {#if above.waits}
          <Row
            href={resolve('/households/[household]/approvals', params)}
            text={m['approvals.title']()}
            icon={listChecks}
          />
        {/if}
        {#if above.nextDraft}
          <Row
            href={resolve('/households/[household]/plan#next-week', params)}
            text={m['plan.next-draft']()}
            icon={calendarDots}
          />
        {/if}
      </ul>
    </Card>
  {/if}

  {#if plan.weeks.length === 0}
    <Card><p>{m['plan.none']()}</p></Card>
  {/if}

  <!-- What became of tasks marked done without a connection (ADR-0019 §7). -->
  <div role="status" class="flex flex-col gap-2 empty:hidden">
    <!-- By place, as two tasks of the same name say the same. -->
    {#each plan.offlineSaid as said, place (place)}
      <p class="wrap-break-word">{said}</p>
    {/each}
    {#if plan.signedOut}
      <p>{m['plan.signed-out']()}</p>
      <!-- In a new tab, as leaving this page loses what waits on it. -->
      <a
        href={resolve(signInFor(page.url.pathname))}
        target="_blank"
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['plan.sign-in']()}
      </a>
    {/if}
  </div>

  {#key form}
    {#if plan.unsure}
      <ErrorSummary heading={m['plan.unsure-title']()} message={plan.unsure} />
    {/if}
  {/key}

  <!-- Of something done that the plan doesn't have, so no week says it. -->
  <p role="status" class="empty:hidden">
    {plan.undoneBeside === 'undone' ? m['plan.also-undone']() : ''}
  </p>
  {#key form}
    {#if plan.undoneBeside === 'failed'}
      <ErrorSummary heading={m['plan.undo-failed']()} message={m['plan.also-not-undone']()} />
    {/if}
  {/key}

  {#if above.runOut.length > 0}
    <DatesRunOut runOut={above.runOut} household={params.household} locale={data.locale} />
  {/if}

  <!-- Swaps waiting for an answer, with what each does to the reader's own balance (ADR-0002 §5). -->
  {#if plan.swaps.length > 0 || plan.swapStatus() || plan.swapProblem()}
    <section aria-labelledby="swaps" class="flex max-w-120 flex-col gap-3">
      <h2 id="swaps" class="text-xl font-semibold">{m['plan.swaps']()}</h2>
      <p role="status" class="wrap-break-word empty:hidden">{plan.swapStatus()}</p>
      {#key form}
        {#if plan.swapProblem()}
          <ErrorSummary heading={m['plan.swap-failed']()} message={plan.swapProblem()} />
        {/if}
      {/key}
      {#if plan.swaps.length > 0}
        <Card>
          <ul aria-labelledby="swaps" class="rows">
            {#each plan.swaps as swap (swap.id)}
              <li class="flex flex-col gap-2 p-4">
                <p id="swap-{swap.id}" class="font-medium wrap-break-word">{swap.said}</p>
                {#if swap.balance}
                  <p class="text-sm wrap-break-word">{swap.balance}</p>
                {/if}
                {#if swap.mayAnswer}
                  <form
                    method="POST"
                    action="?/answer"
                    use:enhance={plan.answer}
                    class="flex flex-wrap gap-3"
                  >
                    <input type="hidden" name="swap" value={swap.id} />
                    <Button
                      type="submit"
                      name="answer"
                      value="accept"
                      aria-describedby="swap-{swap.id}"
                    >
                      {m['plan.swap-accept']()}
                    </Button>
                    <Button
                      type="submit"
                      name="answer"
                      value="decline"
                      variant="outline"
                      aria-describedby="swap-{swap.id}"
                    >
                      {m['plan.swap-decline']()}
                    </Button>
                  </form>
                {:else}
                  <p class="text-sm wrap-break-word text-muted-foreground">{swap.waiting}</p>
                {/if}
                {#if swap.mayWithdraw}
                  <form method="POST" action="?/withdraw" use:enhance={plan.answer}>
                    <input type="hidden" name="swap" value={swap.id} />
                    <Button type="submit" variant="outline" aria-describedby="swap-{swap.id}">
                      {m['plan.swap-withdraw']()}
                    </Button>
                  </form>
                {/if}
              </li>
            {/each}
          </ul>
        </Card>
      {/if}
    </section>
  {/if}

  {#each plan.weeks as week (week.id)}
    <section aria-labelledby={week.id} class="@container flex flex-col gap-4">
      <PlanWeek
        {week}
        alone={data.alone}
        bind:heading={headings[week.id]}
        status={statusOf(week.start)}
        quiet={plan.showsItself}
        problem={problemOf(week.start)}
        redraftProblem={redraftProblemOf(week.start)}
        taskProblem={plan.problemOf(week.start)}
        attempt={form}
        publish={plan.publishThenFocus(() => headings[week.id])}
        submit={plan.thenFocus}
        takeBack={plan.takeBack}
        skipFeedback={plan.skipFeedback}
        drag={drag.current}
      />
    </section>
  {/each}
</main>
