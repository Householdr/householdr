<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import WorkDoneForm from '#lib/components/WorkDoneForm.svelte';
  import { useWorkDone } from '#lib/hooks/use-work-done.svelte.js';
  import { fullDay } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  const work = useWorkDone(
    () => data,
    () =>
      data.tasks.map(({ id, name, date, by }) => {
        const day = fullDay(by ?? date, data.locale);
        return {
          value: `${id}@${date}`,
          label: by
            ? m['ahead.time-by']({ task: name, day })
            : m['ahead.time']({ task: name, day }),
          day: by ? m['plan.by-day']({ day }) : day,
        };
      }),
    () => form,
    { done: m['ahead.done'], gone: m['ahead.not-next'] },
  );
</script>

<svelte:head>
  <title>{m['ahead.page-title']()}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['ahead.title']()}
    trail={[sectionLink('plan', params.household)]}
    intro={m['ahead.intro']()}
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
      <p>{m['ahead.no-plan']()}</p>
    {:else if work.choices.length === 0}
      <p>{m['ahead.none']()}</p>
    {:else}
      {#if !data.alone}
        <p>{m['ahead.counts']()}</p>
      {/if}
      <WorkDoneForm
        {work}
        hint={m['ahead.which-hint']()}
        alone={data.alone ? data.you : undefined}
      />
    {/if}
  </Card>
</main>
