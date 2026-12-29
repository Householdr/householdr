<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import TimeCard from '#lib/components/TimeCard.svelte';
  import { useInsights } from '#lib/hooks/use-insights.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, params }: PageProps = $props();
  const insights = useInsights(() => data);
  const { over } = $derived(insights);
</script>

<svelte:head>
  <title>{m['insights.page-title']()}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['insights.title']()}
    trail={[sectionLink('household', params.household)]}
    intro={insights.words.intro}
  />

  <!-- What the work is, never who had it or whether it was done (ADR-0052 §2). -->
  {#if insights.weeks.rows.length > 0}
    <TimeCard id="weeks" title={m['insights.per-week']()} times={insights.weeks} />
    {#if insights.tasks.rows.length > 0}
      <TimeCard id="areas" title={m['insights.per-area']()} {over} times={insights.areas} />
      <TimeCard id="tasks" title={m['insights.per-task']()} {over} times={insights.tasks} />
    {/if}
    <Card><p>{insights.words.how}</p></Card>
  {:else}
    <Card><p>{m['insights.none']()}</p></Card>
  {/if}
</main>
