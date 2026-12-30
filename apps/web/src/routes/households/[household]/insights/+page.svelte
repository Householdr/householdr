<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import Icon from '#lib/components/Icon.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import PlannedAndDone from '#lib/components/PlannedAndDone.svelte';
  import TimeCard from '#lib/components/TimeCard.svelte';
  import { useInsights } from '#lib/hooks/use-insights.svelte.js';
  import caretDown from '#lib/icons/caret-down.js';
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

  <!-- Of the household as a whole, never who had or did what (ADR-0052 §2). -->
  {#if insights.average}
    <Card as="section" aria-labelledby="average">
      <div class="flex flex-col gap-1">
        <h2 id="average" class="text-lg font-semibold">{m['insights.average-week']()}</h2>
        <p class="text-sm text-muted-foreground">{over.average}</p>
      </div>
      <PlannedAndDone {...insights.average} />
      <details data-list class="group/weeks border-t not-open:mb-(--row-pull)">
        <summary
          class="flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-md py-2 [&::-webkit-details-marker]:hidden"
        >
          <h3 id="weeks" class="grow">{m['insights.week-by-week']()}</h3>
          <Icon path={caretDown} class="size-4 text-muted-foreground group-open/weeks:rotate-180" />
        </summary>
        <ul aria-labelledby="weeks" class="rows border-t pt-3">
          {#each insights.weeks as { id, text, ...week } (id)}
            <li class="py-3"><PlannedAndDone name={text} {...week} /></li>
          {/each}
        </ul>
      </details>
    </Card>
    {#if insights.tasks.rows.length > 0}
      <!-- One bar for all of it, without any area, would say nothing. -->
      {#if data.areas.some(({ name }) => name !== null)}
        <TimeCard
          id="areas"
          title={m['insights.per-area']()}
          over={over.planned}
          times={insights.areas}
        />
      {/if}
      <TimeCard
        id="tasks"
        title={m['insights.per-task']()}
        over={over.planned}
        times={insights.tasks}
      />
    {/if}
    <Card>
      <p>{insights.words.how}</p>
      {#if data.sinceJoined}<p>{m['insights.since-joined']()}</p>{/if}
    </Card>
  {:else}
    <Card><p>{m['insights.none']()}</p></Card>
  {/if}
</main>
