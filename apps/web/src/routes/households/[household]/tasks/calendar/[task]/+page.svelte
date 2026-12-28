<script lang="ts">
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import OwnDates from '#lib/components/OwnDates.svelte';
  import ScheduleFields from '#lib/components/ScheduleFields.svelte';
  import TaskDetails from '#lib/components/TaskDetails.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { scheduleChanges } from '#lib/hooks/use-schedule-editor.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { taskProblems, windowWords } from '#lib/task-words.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();

  const invalid = $derived(form?.invalid ?? []);
  const refused = $derived(invalid.map((id) => ({ id, problem: taskProblems[id]() })));
  /** What the form shows: what was sent when saving didn't work, the task's days otherwise. */
  const values = $derived(form?.values ?? data.values);

  /** Loads the task again after a refusal too, as the page does without JavaScript. */
  const save = scheduleChanges({ reset: false, refreshAll: true });
</script>

<svelte:head>
  <title>
    {m['calendar.task-page-title']({ task: data.task.name, household: data.household })}
  </title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold wrap-break-word">
    {m['calendar.task-title']({ task: data.task.name })}
  </h1>

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.conflict}
      <ErrorSummary heading={m['calendar.failed']()} message={m['task.conflict']()} />
    {:else if refused.length > 0}
      <ErrorSummary
        heading={m['calendar.failed']()}
        message={m['tasks.check']()}
        fields={refused}
      />
    {/if}
  {/key}

  <!-- The task as it is now: the first date it has, which the form may leave to give, and what to
       compare with the form once someone else changed it (ADR-0019 §5). -->
  <section aria-labelledby="current" class="flex flex-col gap-2 rounded-lg border p-4">
    <h2 id="current" class="font-semibold">{m['task.current']()}</h2>
    <TaskDetails
      task={form?.conflict?.current ?? data.task}
      full
      alone={data.alone}
      locale={data.locale}
    />
  </section>

  <p>{m['calendar.task-intro']()}</p>
  {#if data.task.window}
    <!-- Its set times stay around each day (ADR-0004 §4). -->
    <p>{m['calendar.window']({ window: windowWords(data.task.window) })}</p>
  {/if}

  <form method="POST" action="?/save" use:enhance={save} class="flex flex-col gap-4">
    <!-- Enter in a field saves: the default button comes before the editor's own buttons. -->
    <button type="submit" hidden>{m['calendar.save']()}</button>
    <input type="hidden" name="version" value={values.version} />
    {#if data.task.sharedWith.length > 0}
      <OwnDates
        sharesWith={data.task.sharedWith}
        checked={values.ownDates === 'on'}
        locale={data.locale}
      />
    {/if}
    <!-- Made again with the form's values after each change of its rows, which the server sends. A
         first date left to give stays empty rather than today, which the calendar may not have. -->
    {#key values}
      <ScheduleFields
        {values}
        apply
        {invalid}
        problems={taskProblems}
        today=""
        starts={data.starts}
        dates={data.dates}
        action="?/save"
        locale={data.locale}
        fileHref={data.flags['dates-from-file']
          ? resolve('/households/[household]/tasks/[task]/calendar-file?from=setup', params)
          : undefined}
      />
    {/key}
    <Button type="submit" class="w-full">{m['calendar.save']()}</Button>
  </form>

  <a
    href={resolve('/households/[household]/tasks/calendar', params)}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['calendar.back']()}
  </a>
</main>
