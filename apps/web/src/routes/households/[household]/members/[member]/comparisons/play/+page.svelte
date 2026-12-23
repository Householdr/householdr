<script lang="ts">
  import { resolve } from '$app/paths';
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
  <title>{m['first-round.child-page-title']()}</title>
</svelte:head>

<!-- What the child sees, so nothing of the head's. Going on replaces this page in the browser's
     history, so going back leads past it. -->
<main data-sveltekit-replacestate class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  {#if data.round}
    {@const { player, skipped, next } = data.round}
    <h1 class="text-2xl font-semibold wrap-break-word">
      {m['first-round.child-title']({ name: player })}
    </h1>

    <!-- A new summary for every refused answer, so it takes the focus again. -->
    {#key form}
      {#if form?.refused}
        <ErrorSummary heading={m['comparisons.not-saved']()} message={m['comparisons.changed']()} />
      {/if}
    {/key}

    <p>{m['first-round.intro']()}</p>
    <ComparisonPair
      pair={next.pair}
      {skipped}
      keepsSkips
      answer={game.answer}
      question={game.question}
      autofocus={Boolean(form?.answered) || skipped > 0}
      progress={m['first-round.progress']({
        question: next.question,
        questions: next.questions,
      })}
    />
    <form method="GET" class="flex justify-center">
      <Button type="submit" name="stopped" variant="ghost" class="underline underline-offset-4">
        {m['first-round.stop']()}
      </Button>
    </form>
  {:else}
    <!-- svelte-ignore a11y_autofocus -->
    <h1 tabindex="-1" autofocus {@attach game.question} class="text-2xl font-semibold">
      {m['first-round.done-title']()}
    </h1>
    <p>{m['first-round.give-back']()}</p>
    <Button
      href={resolve('/households/[household]', { household: params.household })}
      variant="outline"
      class="w-full"
    >
      {m['first-round.have-back']()}
    </Button>
  {/if}
</main>
