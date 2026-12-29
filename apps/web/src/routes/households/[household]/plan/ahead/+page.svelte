<script lang="ts">
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { NativeSelect, NativeSelectOption } from '#lib/components/ui/native-select/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useAhead } from '#lib/hooks/use-ahead.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  const ahead = useAhead(
    () => data,
    () => form,
  );
  const problems = $derived(ahead.problem?.fields ?? []);
</script>

<svelte:head>
  <title>{m['ahead.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <div class="flex flex-col gap-2">
    <h1 class="text-2xl font-semibold">{m['ahead.title']()}</h1>
    <p>{m['ahead.intro']()}</p>
    {#if !data.alone}
      <p>{m['ahead.counts']()}</p>
    {/if}
  </div>

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if ahead.problem}
      <ErrorSummary heading={m['plan.complete-failed']()} {...ahead.problem} />
    {/if}
  {/key}
  <p role="status" class="empty:hidden">{ahead.status}</p>

  {#if !data.planned}
    <p>{m['ahead.no-plan']()}</p>
  {:else if ahead.times.length === 0}
    <p>{m['ahead.none']()}</p>
  {:else}
    <form method="POST" use:enhance={ahead.send} class="flex flex-col gap-4">
      <div class="flex flex-col gap-2">
        <Label for="time">{m['ahead.which']()}</Label>
        <NativeSelect id="time" name="time" class="w-full" required aria-describedby="time-hint">
          {#each ahead.times as time (time.value)}
            <NativeSelectOption value={time.value} selected={time.selected}>
              {time.label}
            </NativeSelectOption>
          {/each}
        </NativeSelect>
        <p id="time-hint" class="text-sm text-muted-foreground">{m['ahead.which-hint']()}</p>
      </div>
      {#if data.alone}
        <input type="hidden" name="doer" value={data.you} />
      {:else}
        <fieldset
          id={ahead.who}
          tabindex="-1"
          aria-describedby={problems.length > 0 ? 'who-problem' : undefined}
          class="flex min-w-0 flex-col"
        >
          <legend class="mb-1 font-semibold">{m['plan.who']()}</legend>
          <FieldProblem id="who-problem" problem={problems[0]?.problem} />
          {#each ahead.people as person (person.id)}
            <!-- The label around the box makes the whole line its target (UI-8). -->
            <label class="flex min-h-11 items-center gap-3">
              <input
                type="checkbox"
                name="doer"
                value={person.id}
                defaultChecked={person.checked}
                class="size-5 shrink-0 accent-primary"
              />
              <span class="min-w-0 wrap-break-word">{person.name}</span>
            </label>
          {/each}
        </fieldset>
      {/if}
      <Button type="submit" class="w-full">{m['plan.mark-done-button']()}</Button>
    </form>
  {/if}

  <a
    href={resolve('/households/[household]/plan', params)}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['ahead.back']()}
  </a>
</main>
