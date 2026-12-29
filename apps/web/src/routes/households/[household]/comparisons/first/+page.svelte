<script lang="ts">
  import { resolve } from '$app/paths';
  import ComparisonPair from '#lib/components/ComparisonPair.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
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

  <!-- A new summary for every refused answer, so it takes the focus again. -->
  {#key form}
    {#if form?.refused}
      <ErrorSummary heading={m['comparisons.not-saved']()} message={m['comparisons.changed']()} />
    {/if}
  {/key}

  {#if data.next}
    <p>{m['first-round.intro']()}</p>
    <ComparisonPair
      pair={data.next.pair}
      skipped={data.skipped}
      keepsSkips
      answer={game.answer}
      question={game.question}
      autofocus={Boolean(form?.answered) || data.skipped > 0}
      progress={m['first-round.progress']({
        question: data.next.question,
        questions: data.next.questions,
      })}
    />
    <form method="POST" action="?/skip" use:enhance class="flex justify-center">
      <Button type="submit" variant="ghost" class="underline underline-offset-4">
        {m['first-round.skip-rest']()}
      </Button>
    </form>
  {:else}
    <!-- svelte-ignore a11y_autofocus -->
    <h2
      tabindex="-1"
      autofocus={Boolean(form?.answered)}
      {@attach game.question}
      class="text-lg font-semibold"
    >
      {m['first-round.done-title']()}
    </h2>
    <p>{m['first-round.done']()}</p>
    <Button href={resolve('/households/[household]', params)} class="w-full wrap-break-word!">
      {m['comparisons.back']({ household: data.household })}
    </Button>
    <a
      href={resolve('/households/[household]/comparisons', params)}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['first-round.more']()}
    </a>
  {/if}
</main>
