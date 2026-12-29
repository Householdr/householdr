<script lang="ts">
  import type { SubmitFunction } from '$app/forms';
  import { resolve } from '$app/paths';
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import OneOffDetails from '#lib/components/OneOffDetails.svelte';
  import OneOffFields from '#lib/components/OneOffFields.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import Row from '#lib/components/Row.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import trash from '#lib/icons/trash.js';
  import { m } from '#lib/paraglide/messages.js';
  import { oneOffMoved } from '#lib/one-off-added.js';
  import { sectionLink } from '#lib/sections.js';
  import { oneOffFieldId, oneOffProblems } from '#lib/task-words.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();

  /** A one-off may keep the days it has, which may have passed (ADR-0004 §4). */
  const problems = {
    ...oneOffProblems,
    date: m['task.invalid-start'],
    deadline: m['task.invalid-deadline'],
  };
  const invalid = $derived(form?.invalid ?? []);
  const refused = $derived(
    invalid.map((field) => ({ id: oneOffFieldId(field), problem: problems[field]() })),
  );

  /** It closed as missed, now or before, so there is no form left. */
  const closed = $derived(data.closed || form?.closed);

  /** What the form shows: what was sent when saving didn't work, the one-off as saved otherwise. */
  const values = $derived(
    form?.values ?? { ...data.oneOff, duration: String(data.oneOff.duration) },
  );

  /** What became of what was saved, or that the one-off can't be changed any more. */
  const status = $derived.by(() => {
    if (closed) return form?.saved ? m['task.saved-closed']() : m['task.closed']();
    if (form?.moved)
      return oneOffMoved(form.moved, { you: data.you, alone: data.alone, locale: data.locale });
    return form?.saved ? m['task.saved']() : '';
  });
  /**
   * Saves without emptying the form, which shows the one-off as saved, and loads it again after a
   * refusal too, as the page does without JavaScript.
   */
  const save: SubmitFunction =
    () =>
    ({ update }) =>
      update({ reset: false, refreshAll: true });
</script>

<svelte:head>
  <title>{m['task.page-title']({ task: data.oneOff.name, household: data.household })}</title>
</svelte:head>

<main class="page">
  <PageHeader title={data.oneOff.name} trail={[sectionLink('tasks', params.household)]} {status} />

  <Card>
    <!-- A new summary for every attempt, so it takes the focus again. -->
    {#key form}
      {#if form?.conflict}
        <ErrorSummary heading={m['task.failed']()} message={m['task.conflict']()} />
        <!-- The one-off as it is now, to compare with what is still in the form (ADR-0019 §5). -->
        <section aria-labelledby="current" class="flex flex-col gap-2 rounded-lg bg-muted p-4">
          <h2 id="current" class="font-semibold">{m['task.current']()}</h2>
          <OneOffDetails oneOff={form.conflict.current} full locale={data.locale} />
        </section>
      {:else if refused.length > 0}
        <ErrorSummary heading={m['task.failed']()} message={m['tasks.check']()} fields={refused} />
      {/if}
    {/key}

    {#if !closed}
      <form method="POST" action="?/save" use:enhance={save} class="flex max-w-md flex-col gap-4">
        <input type="hidden" name="version" value={values.version} />
        <OneOffFields
          {values}
          {invalid}
          {problems}
          dates={data.dates}
          startingOnMiss={data.oneOff.onMiss}
        />
        <Button type="submit" class="wide-on-phone">{m['task.save']()}</Button>
      </form>
    {/if}
  </Card>

  {#if !closed}
    <Card>
      <ul class="rows">
        <Row
          text={m['task.remove']()}
          icon={trash}
          destructive
          href={resolve('/households/[household]/tasks/one-off/[task]/remove', {
            household: params.household,
            task: data.oneOff.id,
          })}
        />
      </ul>
    </Card>
  {/if}
</main>
