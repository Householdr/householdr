<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import SetupStep from '#lib/components/SetupStep.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useStart } from '#lib/hooks/use-start.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { defaultStart } from '@householdr/domain';
  import { sectionLink } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  const start = useStart(
    () => data.options,
    () => data.locale,
    () => data.alone,
  );
  /** The choice the form shows: what was sent when it was refused, Start now otherwise. */
  const chosen = $derived(form?.when ?? defaultStart);
  /** Nothing to start with: from the beginning, or since the page was opened. */
  const noTasks = $derived(data.noTasks || form?.problem === 'no-tasks');
</script>

<svelte:head>
  <title>{m['start.page-title']()}</title>
</svelte:head>

<main class="page">
  {#if data.setup}
    <SetupStep step={7} tasks={data.setup.tasks} household={params.household} />
  {/if}
  <PageHeader
    title={m['start.title']()}
    trail={data.setup ? [] : [sectionLink('household', params.household)]}
  />

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.problem}
      <ErrorSummary heading={m['start.failed']()} message={start.problem(form.problem)} />
    {/if}
  {/key}

  <Card>
    <!-- Started by someone else meanwhile: the summary says so, and there is nothing left to choose.
       Without JavaScript the page comes back without the choices already. -->
    {#if noTasks}
      <p>{m['start.no-tasks']()}</p>
      <Button
        href={resolve('/households/[household]/tasks/catalogue', params)}
        class="wide-on-phone"
      >
        {m['household.tasks-link']()}
      </Button>
    {:else if start.options.length > 0 && form?.problem !== 'already-started'}
      <p>{data.alone ? m['start.intro-alone']() : m['start.intro']()}</p>
      <form method="POST" use:enhance class="flex flex-col gap-6">
        <fieldset class="flex min-w-0 flex-col gap-4">
          <legend class="mb-2 font-semibold">{m['start.when']()}</legend>
          {#each start.options as option (option.value)}
            <div class="flex flex-col gap-1">
              <!-- The label around the radio makes the whole line its target (UI-8); the hint
                 says in plain words what the choice does. -->
              <label class="flex min-h-11 items-center gap-3 font-medium">
                <input
                  id={option.id}
                  type="radio"
                  name="when"
                  value={option.value}
                  required
                  checked={chosen === option.value}
                  aria-describedby="{option.id}-hint"
                  class="size-5 shrink-0 accent-primary"
                />
                <span class="min-w-0 wrap-break-word">{option.label}</span>
              </label>
              <p id="{option.id}-hint" class="ps-8 text-sm text-muted-foreground">{option.hint}</p>
            </div>
          {/each}
        </fieldset>
        <Button type="submit" class="wide-on-phone">{m['start.submit']()}</Button>
      </form>
    {:else if form?.problem !== 'already-started'}
      <p>{m['start.started']()}</p>
    {/if}
  </Card>

  {#if data.setup}
    <a
      href={resolve('/households/[household]', params)}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['settings.back']()}
    </a>
  {/if}
</main>
