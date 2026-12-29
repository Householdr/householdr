<script lang="ts">
  import { resolve } from '$app/paths';
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import Row from '#lib/components/Row.svelte';
  import TaskDetails from '#lib/components/TaskDetails.svelte';
  import TaskFields from '#lib/components/TaskFields.svelte';
  import TaskRulesFields from '#lib/components/TaskRulesFields.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { scheduleChanges } from '#lib/hooks/use-schedule-editor.svelte.js';
  import { useTaskSettings } from '#lib/hooks/use-task-settings.svelte.js';
  import trash from '#lib/icons/trash.js';
  import { factorText } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
  import { constraintField } from '#lib/task-rules.js';
  import { taskProblems } from '#lib/task-words.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();

  /** A task that has started may keep its first time, which has passed (ADR-0004 §3). */
  const problems = { ...taskProblems, start: m['task.invalid-start'] };
  const invalid = $derived(form?.invalid ?? []);
  const refused = $derived(invalid.map((id) => ({ id, problem: problems[id]() })));

  /** What the form shows: what was sent when saving didn't work, the task as saved otherwise. */
  const values = $derived(
    form?.values ?? {
      ...data.task,
      duration: String(data.task.duration),
      burden: factorText(data.task.burden, data.locale),
      // It keeps the dates it has, until another task's are chosen (ADR-0004 §1).
      sharedWith: '',
      ownDates: '',
      areaId: data.task.areaId ?? '',
      ...data.who,
    },
  );

  const settings = useTaskSettings(
    () => values,
    () => data.members,
    () => data.linkable,
    () => data.locale,
  );

  /**
   * Saves without emptying the form, which shows the task as saved, and loads the task again after
   * a refusal too, as the page does without JavaScript.
   */
  const save = scheduleChanges({ reset: false, refreshAll: true });
</script>

<svelte:head>
  <title>{m['task.page-title']({ task: data.task.name, household: data.household })}</title>
</svelte:head>

<main class="page">
  <PageHeader title={data.task.name} trail={[sectionLink('tasks', params.household)]} />

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.conflict}
      <Card>
        <ErrorSummary heading={m['task.failed']()} message={m['task.conflict']()} />
        <!-- The task as it is now, to compare with what is still in the form (ADR-0019 §5). -->
        <section aria-labelledby="current" class="flex flex-col gap-2 rounded-lg bg-muted p-4">
          <h2 id="current" class="font-semibold">{m['task.current']()}</h2>
          <TaskDetails task={form.conflict.current} full alone={data.alone} locale={data.locale} />
        </section>
      </Card>
    {:else if refused.length > 0}
      <Card>
        <ErrorSummary heading={m['task.failed']()} message={m['tasks.check']()} fields={refused} />
      </Card>
    {/if}
  {/key}

  <p role="status" class="empty:hidden">
    {form?.saved || (!form && data.datesSaved) ? m['task.saved']() : ''}
  </p>

  <!-- Every change to a field says the folded settings in words again. -->
  <form
    method="POST"
    action="?/save"
    use:enhance={save}
    oninput={settings.follow}
    onchange={settings.follow}
    class="flex flex-col gap-4"
  >
    <input type="hidden" name="version" value={values.version} />
    {#if data.task.template}
      <!-- The name as shown, so saving it unchanged keeps a template's copy following it. -->
      <input type="hidden" name="shown-name" value={data.task.name} />
    {/if}
    {#if data.alone}
      <!-- Kept as they are for when someone joins (ADR-0036 §2). -->
      <input type="hidden" name="minimumAge" value={values.minimumAge} />
      <input type="hidden" name="linkedTo" value={values.linkedTo} />
      {#each Object.entries(values.constraints) as [member, constraint] (member)}
        <input type="hidden" name={constraintField(member)} value={constraint} />
      {/each}
    {/if}
    {#snippet who()}
      <TaskRulesFields
        {values}
        members={data.members}
        linkable={data.linkable}
        {invalid}
        {problems}
      />
    {/snippet}
    <TaskFields
      {values}
      {invalid}
      {problems}
      starts={data.starts}
      dates={data.dates}
      today={data.today}
      shareable={data.shareable}
      sharesWith={data.task.sharedWith}
      areas={data.areas}
      startingOnMiss={data.task.onMiss}
      action="?/save"
      submit={m['task.save']()}
      alone={data.alone}
      locale={data.locale}
      fileHref={resolve('/households/[household]/tasks/[task]/calendar-file', params)}
      {settings}
      who={data.alone ? undefined : who}
    />
    <Button type="submit" class="wide-on-phone">{m['task.save']()}</Button>
  </form>

  <Card>
    <ul class="rows">
      <Row
        text={m['task.remove']()}
        icon={trash}
        destructive
        href={resolve('/households/[household]/tasks/[task]/remove', {
          household: params.household,
          task: data.task.id,
        })}
      />
    </ul>
  </Card>
</main>
