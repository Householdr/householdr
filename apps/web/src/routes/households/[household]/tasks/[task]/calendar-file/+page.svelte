<script lang="ts">
  import { resolve } from '$app/paths';
  import type { SubmitFunction } from '$app/forms';
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import OwnDates from '#lib/components/OwnDates.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import TaskDetails from '#lib/components/TaskDetails.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance, moveFocus } from '#lib/enhance.js';
  import { dayText } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();

  const refusals = {
    missing: m['dates-file.missing'],
    'too-large': m['dates-file.too-large'],
    unreadable: m['dates-file.unreadable'],
    'no-dates': m['dates-file.no-dates'],
  };
  const fileProblem = $derived(form?.refused && refusals[form.refused]());
  const found = $derived(form?.found);
  /** Why the titles that were ticked weren't saved. */
  const pickProblem = $derived.by(() => {
    if (form?.tooMany === undefined) return undefined;
    return form.tooMany > 0
      ? m['dates-file.too-many']({ count: form.tooMany })
      : m['dates-file.none-picked']();
  });
  /** What the file had that can't be taken over. */
  const leftOut = $derived(found ?? form?.leftOut);

  /** The heading of what is in the file, once it is shown. */
  let titles = $state<HTMLElement>();

  const query = $derived(data.setup ? '&from=setup' : '');
  const back = $derived(
    data.setup
      ? resolve('/households/[household]/tasks/calendar/[task]', params)
      : resolve('/households/[household]/tasks/[task]', params),
  );

  /** Shows what is in the file, and moves the focus there, as the form's address does (UI-7). */
  const read: SubmitFunction =
    () =>
    async ({ formElement, update }) => {
      await update({ reset: false });
      moveFocus(formElement, titles);
    };
  /** Keeps what is ticked. */
  const save: SubmitFunction =
    () =>
    ({ update }) =>
      update({ reset: false });
</script>

<svelte:head>
  <title>
    {m['dates-file.page-title']({ task: data.task.name, household: data.household })}
  </title>
</svelte:head>

{#snippet leftOutNotes()}
  {#if leftOut && leftOut.repeating > 0}
    <p>{m['dates-file.repeating']({ count: leftOut.repeating })}</p>
  {/if}
  {#if leftOut && leftOut.unreadable > 0}
    <p>{m['dates-file.undated']({ count: leftOut.unreadable })}</p>
  {/if}
{/snippet}

<main class="page">
  <!-- Setting up goes step by step, so without a breadcrumb (ADR-0049 §2). -->
  <PageHeader
    title={m['dates-file.title']({ task: data.task.name })}
    trail={data.setup
      ? []
      : [sectionLink('tasks', params.household), { href: back, text: data.task.name }]}
  />

  <Card>
    <!-- A new summary for every attempt, so it takes the focus again. -->
    {#key form}
      {#if form?.conflict}
        <ErrorSummary heading={m['dates-file.failed']()} message={m['dates-file.conflict']()} />
        <!-- The task as it is now, whose dates saving again replaces (ADR-0019 §5). -->
        <section aria-labelledby="current" class="flex flex-col gap-2 rounded-lg bg-muted p-4">
          <h2 id="current" class="font-semibold">{m['task.current']()}</h2>
          <TaskDetails alone={data.alone} task={form.conflict.current} full locale={data.locale} />
        </section>
      {:else if fileProblem}
        <ErrorSummary
          heading={m['dates-file.not-read']()}
          message={m['tasks.check']()}
          fields={[{ id: 'file', problem: fileProblem }]}
        />
        {@render leftOutNotes()}
      {:else if pickProblem}
        <ErrorSummary
          heading={m['dates-file.failed']()}
          message={m['tasks.check']()}
          fields={[{ id: 'pick', problem: pickProblem }]}
        />
      {/if}
    {/key}

    {#if found}
      <section aria-labelledby="titles" class="flex flex-col gap-4">
        <h2 bind:this={titles} id="titles" tabindex="-1" class="text-lg font-semibold">
          {m['dates-file.pick-title']()}
        </h2>
        {@render leftOutNotes()}
        <form
          method="POST"
          action="?/save{query}"
          enctype="multipart/form-data"
          use:enhance={save}
          class="flex flex-col gap-4"
        >
          <input type="hidden" name="titles" value={JSON.stringify(found.titles)} />
          <input type="hidden" name="version" value={found.version} />
          <input type="hidden" name="repeating" value={found.repeating} />
          <input type="hidden" name="unreadable" value={found.unreadable} />
          <fieldset
            class="flex min-w-0 flex-col gap-1"
            aria-describedby={pickProblem ? 'pick-hint pick-problem' : 'pick-hint'}
          >
            <legend class="mb-1 text-sm font-medium">{m['dates-file.pick']()}</legend>
            <p id="pick-hint" class="text-sm text-muted-foreground">
              {m['dates-file.pick-hint']()}
            </p>
            {#each found.titles as { name, dates }, i (i)}
              <label class="flex min-h-11 items-start gap-3 py-2">
                <input
                  id={i === 0 ? 'pick' : `pick-${String(i)}`}
                  type="checkbox"
                  name="pick"
                  value={i}
                  checked={found.picked.includes(i)}
                  class="mt-0.5 size-5 shrink-0 accent-primary"
                />
                <span class="flex min-w-0 flex-col wrap-break-word">
                  <!-- As plain text, which the file's writer chose, in its own direction. -->
                  <bdi>{name || m['dates-file.untitled']()}</bdi>
                  <span class="text-sm text-muted-foreground">
                    {m['dates-file.dates']({
                      count: dates.length,
                      first: dayText(dates[0] ?? '', data.locale),
                    })}
                  </span>
                </span>
              </label>
            {/each}
            <FieldProblem id="pick-problem" problem={pickProblem} />
          </fieldset>
          {#if data.task.sharedWith.length > 0}
            <OwnDates
              sharesWith={data.task.sharedWith}
              checked={found.ownDates}
              locale={data.locale}
            />
          {/if}
          <Button type="submit" class="wide-on-phone">{m['dates-file.save']()}</Button>
        </form>
      </section>
    {:else}
      <p>{m['dates-file.intro']()}</p>
      <p>{m['dates-file.replaces']()}</p>
    {/if}

    <!-- The address leads to the titles, where the page without scripts goes on. -->
    <form
      method="POST"
      action="?/read{query}#titles"
      enctype="multipart/form-data"
      use:enhance={read}
      class="flex flex-col gap-4"
    >
      <div class="flex flex-col gap-2">
        <Label for="file">{found ? m['dates-file.other-file']() : m['dates-file.file']()}</Label>
        <Input
          id="file"
          name="file"
          type="file"
          accept=".ics,text/calendar"
          required
          aria-invalid={fileProblem ? true : undefined}
          aria-describedby={fileProblem ? 'file-hint file-problem' : 'file-hint'}
        />
        <p id="file-hint" class="text-sm text-muted-foreground">{m['dates-file.file-hint']()}</p>
        <FieldProblem id="file-problem" problem={fileProblem} />
      </div>
      <Button type="submit" variant={found ? 'outline' : 'default'} class="wide-on-phone">
        {m['dates-file.read']()}
      </Button>
    </form>

    {#if data.setup}
      <a href={back} class="flex min-h-11 items-center self-start underline underline-offset-4">
        {m['dates-file.back']()}
      </a>
    {/if}
  </Card>
</main>
