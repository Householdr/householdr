<script lang="ts">
  import { resolve } from '$app/paths';
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import TaskDetails from '#lib/components/TaskDetails.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();

  /** The task to confirm: as it is now, after it changed since the page was loaded (ADR-0019 §5). */
  const task = $derived(form?.conflict.current ?? data.task);
  const page = $derived(
    resolve('/households/[household]/tasks/[task]', { household: params.household, task: task.id }),
  );
</script>

<svelte:head>
  <title>{m['task.remove-page-title']({ task: task.name, household: data.household })}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['task.remove-title']({ task: task.name })}
    trail={[sectionLink('tasks', params.household), { href: page, text: task.name }]}
  />

  <Card>
    <!-- A new summary for every attempt, so it takes the focus again. -->
    {#key form}
      {#if form?.conflict}
        <ErrorSummary heading={m['task.remove-failed']()} message={m['task.remove-conflict']()} />
        <section aria-labelledby="current" class="flex flex-col gap-2 rounded-lg bg-muted p-4">
          <h2 id="current" class="font-semibold">{m['task.current']()}</h2>
          <TaskDetails task={form.conflict.current} full alone={data.alone} locale={data.locale} />
        </section>
      {/if}
    {/key}

    <p>{m['task.remove-intro']()}</p>

    <form method="POST" use:enhance class="flex flex-wrap gap-3">
      <input type="hidden" name="version" value={task.version} />
      <Button type="submit" variant="destructive">{m['task.remove-confirm']()}</Button>
      <Button href={page} variant="outline">{m['task.keep']()}</Button>
    </form>
  </Card>
</main>
