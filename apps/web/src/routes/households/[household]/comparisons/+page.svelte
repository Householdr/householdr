<script lang="ts">
  import { resolve } from '$app/paths';
  import ComparisonPair from '#lib/components/ComparisonPair.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { useComparisons } from '#lib/hooks/use-comparisons.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  const game = useComparisons();
</script>

<svelte:head>
  <title>{m['comparisons.page-title']({ household: data.household })}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['comparisons.title']()}</h1>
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
        <ol aria-labelledby="order" class="flex flex-col divide-y rounded-lg border">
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

  <a
    href={resolve('/households/[household]', params)}
    class="flex min-h-11 items-center self-start wrap-break-word underline underline-offset-4"
  >
    {m['comparisons.back']({ household: data.household })}
  </a>
</main>
