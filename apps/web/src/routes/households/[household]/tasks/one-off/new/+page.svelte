<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import OneOffFields from '#lib/components/OneOffFields.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { oneOffAdded } from '#lib/one-off-added.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
  import { oneOffFieldId, oneOffProblems } from '#lib/task-words.js';
  import { defaultOnMiss } from '@householdr/domain';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();

  const invalid = $derived(form?.invalid ?? []);
  const refused = $derived(
    invalid.map((field) => ({ id: oneOffFieldId(field), problem: oneOffProblems[field]() })),
  );

  /**
   * What the form shows: what was sent when it was refused, the defaults otherwise, today
   * as its day, which the plan page's shortcut leads to (ADR-0006 §3, clarification).
   */
  const values = $derived(
    form?.values ?? {
      name: '',
      duration: '',
      date: data.starts.earliest,
      deadline: '',
      onMiss: defaultOnMiss,
    },
  );
</script>

<svelte:head>
  <title>{m['tasks.add-one-off-page-title']({ household: data.household })}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['tasks.add-one-off']()}
    trail={[sectionLink('tasks', params.household)]}
    intro={m['tasks.add-one-off-intro']()}
  />

  <Card>
    <!-- A new summary for every attempt, so it takes the focus again. -->
    {#key form}
      {#if form?.invalid}
        <ErrorSummary
          heading={m['tasks.add-one-off-failed']()}
          message={m['tasks.check']()}
          fields={refused}
        />
      {/if}
    {/key}

    <p role="status" class="wrap-break-word empty:hidden">
      {form?.added
        ? oneOffAdded(form.added, {
            you: data.you,
            alone: data.alone,
            locale: data.locale,
          })
        : ''}
    </p>

    <form method="POST" action="?/add" use:enhance class="flex max-w-md flex-col gap-4">
      <OneOffFields
        {values}
        {invalid}
        problems={oneOffProblems}
        dates={data.starts}
        startingOnMiss={defaultOnMiss}
      />
      <Button type="submit" class="wide-on-phone">{m['tasks.add-one-off-submit']()}</Button>
    </form>
  </Card>
</main>
