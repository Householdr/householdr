<script lang="ts">
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import HomeQuestions from '#lib/components/HomeQuestions.svelte';
  import SetupContinue from '#lib/components/SetupContinue.svelte';
  import SetupStep from '#lib/components/SetupStep.svelte';
  import TemplateChoice from '#lib/components/TemplateChoice.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { choicesProblemId, useTemplateChoices } from '#lib/hooks/use-template-choices.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  const tasks = $derived(resolve('/households/[household]/tasks', params));
  const choices = useTemplateChoices(
    () => form ?? undefined,
    () => data.areas,
    () => (data.answered ? data.home : undefined),
    () => data.locale,
    () => tasks,
  );
  /** What explains the questions and the tasks: alone, about their own home (ADR-0036 §2). */
  const intros = $derived.by(() => {
    if (data.choosing) {
      return data.alone
        ? {
            home: m['home.intro-choosing-alone'](),
            chores: m['catalogue.intro-choosing-alone'](),
          }
        : { home: m['home.intro-choosing'](), chores: m['catalogue.intro-choosing']() };
    }
    return data.alone
      ? { home: m['home.intro-alone'](), chores: m['catalogue.intro-alone']() }
      : { home: m['home.intro'](), chores: m['catalogue.intro']() };
  });
  /** Step 3 until the questions are answered or skipped, which the address says (ADR-0007 §2). */
  const step = $derived(data.answered ? 4 : 3);
  /** The page with the questions skipped: answered as they stand, which leads to the tasks. */
  const skipped = $derived(
    resolve(
      `/households/[household]/tasks/catalogue?${new URLSearchParams(
        ['', ...data.home].map((has) => ['home', has]),
      ).toString()}#choices`,
      params,
    ),
  );
  /** Whether a task listed asks when it was last done, which one hint explains for all. */
  const asksLastDone = $derived(
    choices.areas.some(({ templates }) =>
      templates.some(({ frequency }) => frequency === 'since-last-done'),
    ),
  );
</script>

<svelte:head>
  <title>{m['catalogue.page-title']({ household: data.household })}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  {#if data.setup}
    <SetupStep {step} tasks={data.setup.tasks} household={params.household} />
  {/if}
  <h1 class="text-2xl font-semibold">{m['catalogue.title']()}</h1>

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if choices.summary}
      <ErrorSummary {...choices.summary} />
    {/if}
  {/key}

  {#if data.areas.length === 0}
    <p>{m['catalogue.none-left']()}</p>
  {:else}
    <!-- Step 3, which can be skipped, and is asked again when adding tasks later (ADR-0007 §2). -->
    <section aria-labelledby="home" class="flex flex-col gap-4">
      <h2 id="home" class="text-lg font-semibold">{m['home.questions-title']()}</h2>
      <p>{intros.home}</p>
      <HomeQuestions home={data.home} alone={data.alone} show="#choices" />
      {#if data.setup && data.choosing && step === 3}
        <a
          href={skipped}
          data-sveltekit-reload
          class="flex min-h-11 items-center self-start underline underline-offset-4"
        >
          {m['setup.skip-questions']()}
        </a>
      {/if}
    </section>

    <!-- Step 4, where the answers lead: its heading takes the focus. -->
    <h2 id="choices" tabindex="-1" class="scroll-mt-4 text-lg font-semibold">
      {m['catalogue.choices']()}
    </h2>
    <p>{intros.chores}</p>
    {#if !data.choosing}
      <p class="text-sm text-muted-foreground">{m['catalogue.left-out']()}</p>
    {/if}
  {/if}

  {#if data.areas.length > 0 && choices.areas.length === 0}
    <p>{m['catalogue.none-fit']()}</p>
  {:else if choices.areas.length > 0}
    <form
      method="POST"
      action={choices.action}
      use:enhance={choices.submit}
      class="flex flex-col gap-6"
    >
      <!-- Next to the choices as well as in the summary, describing the first, which it links to. -->
      <FieldProblem id={choicesProblemId} problem={choices.none} />
      <!-- Once for every field of when a task was last done, which each field is described by. -->
      {#if asksLastDone}
        <p id="last-done-hint" class="text-sm text-muted-foreground">
          {m['catalogue.last-done-hint']()}
        </p>
      {/if}
      <!-- Grouped by the household's area each task joins, in the catalogue's order (ADR-0007 §6). -->
      {#each choices.areas as group (group.area)}
        <fieldset class="flex min-w-0 flex-col gap-2">
          <legend class="mb-2 font-semibold wrap-break-word">{group.name}</legend>
          <ul class="flex flex-col divide-y rounded-lg border">
            {#each group.templates as template (template.key)}
              <TemplateChoice
                {template}
                today={data.today}
                hint="last-done-hint"
                chosen={choices.chosen(template)}
                lastDone={choices.lastDone(template.key)}
                problem={choices.problem(template.key)}
                none={choices.none !== undefined && template.key === choices.first}
                locale={data.locale}
              />
            {/each}
          </ul>
        </fieldset>
      {/each}
      <Button type="submit" class="w-full" disabled={choices.busy}>{m['catalogue.add']()}</Button>
    </form>
  {/if}

  <!-- Skipping step 4 adds what is ticked, so that is its button above until a task was added. -->
  {#if data.setup && !data.choosing}
    <SetupContinue step={4} household={params.household} />
  {/if}

  <a href={tasks} class="flex min-h-11 items-center self-start underline underline-offset-4">
    {m['catalogue.back']()}
  </a>
</main>
