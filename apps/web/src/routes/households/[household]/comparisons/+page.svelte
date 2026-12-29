<script lang="ts">
  import { resolve } from '$app/paths';
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import ComparisonPair from '#lib/components/ComparisonPair.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { useComparisons } from '#lib/hooks/use-comparisons.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  const game = useComparisons();
</script>

<svelte:head>
  <title>{m['comparisons.page-title']({ household: data.household })}</title>
</svelte:head>

<main class="page">
  <!-- It goes step by step, so it has neither a menu nor a breadcrumb (ADR-0049 §2). -->
  <PageHeader title={m['comparisons.title']()} />
  <Card>
    <p>{m['comparisons.why']()}</p>

    <!-- A new summary for every refused answer, so it takes the focus again. -->
    {#key form}
      {#if form?.refused}
        <ErrorSummary heading={m['comparisons.not-saved']()} message={m['comparisons.changed']()} />
      {/if}
    {/key}

    <p role="status" class="wrap-break-word empty:hidden">
      {form?.answered ? m['comparisons.answered'](form.answered) : ''}
    </p>

    {#if data.pair}
      <ComparisonPair
        pair={data.pair}
        skipped={data.skipped}
        answer={game.answer}
        question={game.question}
        autofocus={Boolean(form?.answered) || data.skipped > 0}
      />

      <!-- The member's burdens as an order, without figures: their answers show as tasks moving in
         it (ADR-0003 §5, clarification). -->
      <section aria-labelledby="order" class="flex flex-col gap-4">
        <h2 id="order" class="text-lg font-semibold">{m['comparisons.order']()}</h2>
        {#if data.answered}
          <p class="text-sm text-muted-foreground">{m['comparisons.order-hint']()}</p>
          <ol aria-labelledby="order" class="rows">
            {#each data.hardestFirst as task (task.id)}
              <li class="p-4 wrap-break-word">{task.name}</li>
            {/each}
          </ol>
        {:else}
          <p>{m['comparisons.order-none']()}</p>
        {/if}
      </section>
    {:else}
      <p>{m['comparisons.none']()}</p>
    {/if}
  </Card>
  <Button
    href={resolve('/households/[household]', params)}
    variant="outline"
    class="wide-on-phone self-start"
  >
    {m['comparisons.back']({ household: data.household })}
  </Button>
</main>
