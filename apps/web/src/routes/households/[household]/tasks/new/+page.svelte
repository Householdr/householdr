<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import TaskFields from '#lib/components/TaskFields.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { scheduleChanges } from '#lib/hooks/use-schedule-editor.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
  import { scheduleValues } from '#lib/task-schedule.js';
  import { taskProblems } from '#lib/task-words.js';
  import { defaultOnMiss } from '@householdr/domain';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();

  const invalid = $derived(form?.invalid ?? []);
  const refused = $derived(invalid.map((id) => ({ id, problem: taskProblems[id]() })));

  /** What the form shows: what was sent when it was refused, the defaults otherwise. */
  const values = $derived(
    form?.values ?? {
      name: '',
      duration: '',
      frequency: 'weekly',
      everyCount: '',
      everyUnit: 'weeks',
      start: data.starts.earliest,
      onMiss: defaultOnMiss,
      // Any time that week, unless set: then the day itself, from 08:00 to 20:00 (ADR-0004 §4).
      when: 'week',
      fromDay: '0',
      fromTime: '08:00',
      toDay: '0',
      toTime: '20:00',
      // One rule from today, for a task on an advanced schedule (ADR-0004 §3).
      ...scheduleValues(undefined, data.starts.earliest),
      // None chosen yet: the choice starts on the first task to share dates with (ADR-0004 §1).
      sharedWith: '',
      ownDates: '',
      areaId: '',
    },
  );
</script>

<svelte:head>
  <title>{m['tasks.add-page-title']({ household: data.household })}</title>
</svelte:head>

<main class="page">
  <PageHeader title={m['tasks.add']()} trail={[sectionLink('tasks', params.household)]} />

  <Card>
    <!-- A new summary for every attempt, so it takes the focus again. -->
    {#key form}
      {#if form?.invalid}
        <ErrorSummary
          heading={m['tasks.add-failed']()}
          message={m['tasks.check']()}
          fields={refused}
        />
      {/if}
    {/key}

    <p role="status" class="wrap-break-word empty:hidden">
      {form?.added ? m['tasks.added']({ name: form.added }) : ''}
    </p>

    <form
      method="POST"
      action="?/add"
      use:enhance={scheduleChanges()}
      class="flex max-w-md flex-col gap-4"
    >
      <TaskFields
        {values}
        {invalid}
        problems={taskProblems}
        starts={data.starts}
        dates={data.dates}
        today={data.starts.earliest}
        shareable={data.shareable}
        sharesWith={[]}
        areas={data.areas}
        startingOnMiss={defaultOnMiss}
        action="?/add"
        submit={m['tasks.submit']()}
        alone={data.alone}
        locale={data.locale}
      />
      <Button type="submit" class="wide-on-phone">{m['tasks.submit']()}</Button>
    </form>
  </Card>
</main>
