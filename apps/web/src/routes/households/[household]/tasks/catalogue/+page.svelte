<script lang="ts">
  import { enhance } from '$app/forms';
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import TemplateChoice from '#lib/components/TemplateChoice.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { useTemplateChoices } from '#lib/hooks/use-template-choices.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  const choices = useTemplateChoices(
    () => form ?? undefined,
    () => data.areas[0]?.templates[0]?.key,
    () => data.locale,
  );
</script>

<svelte:head>
  <title>{m['catalogue.page-title']({ household: data.household })}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['catalogue.title']()}</h1>

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if choices.summary}
      <ErrorSummary {...choices.summary} />
    {/if}
  {/key}

  {#if data.areas.length === 0}
    <p>{m['catalogue.none-left']()}</p>
  {:else}
    <p>{m['catalogue.intro']()}</p>
    <p class="text-sm text-muted-foreground">{m['catalogue.left-out']()}</p>

    <form method="POST" action="?/add" use:enhance={choices.submit} class="flex flex-col gap-6">
      <!-- Grouped by the household's area each task joins, in the catalogue's order (ADR-0007 §6). -->
      {#each data.areas as group (group.area)}
        <fieldset class="flex min-w-0 flex-col gap-2">
          <legend class="mb-2 text-lg font-semibold wrap-break-word">{group.name}</legend>
          <ul class="flex flex-col divide-y rounded-lg border">
            {#each group.templates as template (template.key)}
              <TemplateChoice
                {template}
                today={data.today}
                chosen={choices.chosen(template.key)}
                lastDone={choices.lastDone(template.key)}
                problem={choices.problem(template.key)}
                locale={data.locale}
              />
            {/each}
          </ul>
        </fieldset>
      {/each}
      <Button type="submit" class="w-full" disabled={choices.busy}>{m['catalogue.add']()}</Button>
    </form>
  {/if}

  <a
    href={resolve('/households/[household]/tasks', params)}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['catalogue.back']()}
  </a>
</main>
