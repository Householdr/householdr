<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import WorkDoneForm from '#lib/components/WorkDoneForm.svelte';
  import { useWorkDone } from '#lib/hooks/use-work-done.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  const work = useWorkDone(
    () => data,
    () => data.tasks.map(({ id, name }) => ({ value: id, label: name })),
    () => form,
    { done: m['extra.done'], gone: m['extra.gone'] },
  );
</script>

<svelte:head>
  <title>{m['extra.page-title']()}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['extra.title']()}
    trail={[sectionLink('plan', params.household)]}
    intro={m['extra.intro']()}
    status={work.status}
  />

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if work.problem}
      <ErrorSummary heading={m['plan.complete-failed']()} {...work.problem} />
    {/if}
  {/key}

  <Card>
    {#if !data.planned}
      <p>{m['extra.no-plan']()}</p>
    {:else if work.choices.length === 0}
      <p>{m['extra.none']()}</p>
    {:else}
      <WorkDoneForm {work} hint={m['extra.which-hint']()} id={data.id} />
    {/if}
  </Card>
</main>
