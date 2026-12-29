<script lang="ts">
  import { resolve } from '$app/paths';
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import HomeQuestions from '#lib/components/HomeQuestions.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import SetupContinue from '#lib/components/SetupContinue.svelte';
  import SetupStep from '#lib/components/SetupStep.svelte';
  import TemplateChoice from '#lib/components/TemplateChoice.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance } from '#lib/enhance.js';
  import {
    choicesProblemId,
    foundId,
    searchId,
    useTemplateChoices,
  } from '#lib/hooks/use-template-choices.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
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

<main class="page">
  {#if data.setup}
    <SetupStep {step} tasks={data.setup.tasks} household={params.household} />
  {/if}
  <!-- Setting up goes step by step, so without a breadcrumb (ADR-0049 §2). -->
  <PageHeader
    title={m['catalogue.title']()}
    trail={data.setup ? [] : [sectionLink('tasks', params.household)]}
  />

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
    <Card as="section" aria-labelledby="home">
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
    </Card>

    <!-- Step 4, where the answers lead: its heading takes the focus. -->
    <Card as="section" aria-labelledby="choices">
      <h2 id="choices" tabindex="-1" class="scroll-mt-4 text-lg font-semibold">
        {m['catalogue.choices']()}
      </h2>
      <p>{intros.chores}</p>
      {#if !data.choosing}
        <p class="text-sm text-muted-foreground">{m['catalogue.left-out']()}</p>
      {/if}

      {#if choices.areas.length === 0}
        <p>{m['catalogue.none-fit']()}</p>
      {:else}
        <form
          method="POST"
          action={choices.action}
          use:enhance={choices.submit}
          class="flex flex-col gap-6"
        >
          <!-- In the same form, and with the first button, which Enter presses in the search field: so a
           search never adds a task, and one without scripts keeps what is ticked. -->
          <search class="flex flex-col gap-2">
            <Label for={searchId}>{m['catalogue.search']()}</Label>
            <div class="flex flex-wrap gap-2">
              <Input
                id={searchId}
                name="search"
                type="search"
                autocomplete="off"
                enterkeyhint="search"
                bind:value={choices.search}
                class="flex-[1_1_10rem]"
              />
              <Button
                type="submit"
                variant="outline"
                formaction={choices.searchAction}
                formnovalidate
              >
                {m['catalogue.search-submit']()}
              </Button>
            </div>
            <p id={foundId} role="status" tabindex="-1" class="scroll-mt-4 text-sm wrap-break-word">
              {choices.found}
            </p>
          </search>
          {#if choices.nothingFound}
            <div>
              {#if choices.anyTicked}
                <p>{m['catalogue.own-first']()}</p>
              {/if}
              <a
                href={resolve('/households/[household]/tasks/new', params)}
                class="flex min-h-11 items-center self-start underline underline-offset-4"
              >
                {m['catalogue.own']()}
              </a>
            </div>
          {/if}
          <!-- Next to the choices as well as in the summary, describing the first, which it links to. -->
          <FieldProblem id={choicesProblemId} problem={choices.none} />
          <!-- Once for every field of when a task was last done, which each field is described by. -->
          {#if asksLastDone}
            <p
              id="last-done-hint"
              hidden={choices.nothingFound}
              class="text-sm text-muted-foreground"
            >
              {m['catalogue.last-done-hint']()}
            </p>
          {/if}
          <!-- Grouped by the household's area each task joins, in the catalogue's order (ADR-0007 §6).
           Its parts have their roles written out: Safari forgets that a table is one once its rows
           are laid out in another way, as they are where it is narrow. -->
          <div class="@container" hidden={choices.nothingFound}>
            <!-- svelte-ignore a11y_no_redundant_roles -->
            <table role="table" aria-labelledby="choices" class="block w-full @2xl:table">
              <thead role="rowgroup" class="sr-only @2xl:not-sr-only @2xl:table-header-group">
                <tr role="row" class="text-start text-sm text-muted-foreground">
                  <th scope="col" role="columnheader" class="px-2 pb-2 text-start font-medium">
                    {m['catalogue.column-add']()}
                  </th>
                  <th scope="col" role="columnheader" class="pb-2 text-start font-medium">
                    {m['catalogue.column-task']()}
                  </th>
                  <th scope="col" role="columnheader" class="w-60 pb-2 text-start font-medium">
                    {m['tasks.how-often']()}
                  </th>
                  <th scope="col" role="columnheader" class="pb-2 text-start font-medium">
                    {m['tasks.how-long']()}
                  </th>
                </tr>
              </thead>
              {#each choices.areas as group (group.area)}
                <tbody
                  role="rowgroup"
                  aria-labelledby="area-{group.area}"
                  hidden={!group.templates.some(({ key }) => choices.shown(key))}
                  class="block @2xl:table-row-group"
                >
                  <tr role="row" class="block @2xl:table-row">
                    <th
                      id="area-{group.area}"
                      scope="rowgroup"
                      role="rowheader"
                      colspan="4"
                      class="block pt-6 pb-2 text-start font-semibold wrap-break-word @2xl:table-cell"
                    >
                      {group.name}
                    </th>
                  </tr>
                  {#each group.templates as template (template.key)}
                    <TemplateChoice
                      {template}
                      today={choices.checksDay(template.key) ? data.today : undefined}
                      hint="last-done-hint"
                      shown={choices.shown(template.key)}
                      bind:chosen={
                        () => choices.chosen(template.key),
                        (on) => {
                          choices.choose(template.key, on);
                        }
                      }
                      bind:lastDone={
                        () => choices.lastDone(template.key),
                        (day) => {
                          choices.setLastDone(template.key, day);
                        }
                      }
                      problem={choices.problem(template.key)}
                      none={choices.none !== undefined && template.key === choices.first}
                      locale={data.locale}
                    />
                  {/each}
                </tbody>
              {/each}
            </table>
          </div>
          <div class="flex flex-col gap-2">
            <p class="text-sm empty:hidden">
              {[choices.ticked, choices.tickedHidden].filter(Boolean).join(' ')}
            </p>
            <Button type="submit" class="w-full" disabled={choices.busy} onclick={choices.showAll}>
              {m['catalogue.add']()}
            </Button>
          </div>
        </form>
      {/if}
    </Card>
  {/if}

  <!-- Skipping step 4 adds what is ticked, so that is its button above until a task was added. -->
  {#if data.setup && !data.choosing}
    <SetupContinue step={4} household={params.household} />
  {/if}
</main>
