<script lang="ts">
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useStepDown } from '#lib/hooks/use-step-down.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  const stepDown = useStepDown(() => data);
  const lastHead = $derived(data.expected === 'successor');
</script>

<svelte:head>
  <title>{m['step-down.page-title']({ household: data.household })}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['step-down.title']()}</h1>

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.problem}
      <ErrorSummary heading={m['step-down.failed']()} message={stepDown.problem(form.problem)} />
    {/if}
  {/key}

  <p>{lastHead ? m['step-down.last-head']() : m['step-down.at-once']()}</p>
  {#if data.expected === 'closes'}
    <!-- Every other head agreed to delete the household (ADR-0012 §6, clarification). -->
    <p class="font-medium">{m['step-down.closes']()}</p>
  {:else}
    <p>{m['step-down.after']()}</p>
  {/if}

  {#if data.waitDays}
    <!-- After a recovery with a code (ADR-0030 §2). -->
    <p>{m['recovery-wait.head']({ count: data.waitDays })}</p>
  {:else if stepDown.step === 'nobody'}
    <p>{m['step-down.nobody']()}</p>
  {:else if stepDown.step === 'two factors'}
    <!-- The last head asks someone, which head powers are needed for (ADR-0010 §3). -->
    <p>{m['step-down.two-factors']()}</p>
    <a
      href={resolve('/security')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['household.two-factors-link']()}
    </a>
  {:else if stepDown.step === 'confirm'}
    <!-- It needs a recent sign-in (ADR-0010 §6); the security page says so. -->
    <p>{m['remove.confirm']()}</p>
    <a
      href={resolve('/security?confirm=head-role')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['remove.confirm-link']()}
    </a>
  {:else}
    <form method="POST" use:enhance={stepDown.send} class="flex flex-col gap-6">
      <!-- What this page says stepping down does: if that has changed, the page is shown again. -->
      <input type="hidden" name="expected" value={data.expected} />
      {#if lastHead}
        <fieldset class="flex min-w-0 flex-col gap-2">
          <legend class="mb-2 font-semibold">{m['step-down.successor']()}</legend>
          {#each data.successors as { id, name } (id)}
            <!-- The label around the radio makes the whole line its target (UI-8). -->
            <label class="flex min-h-11 items-center gap-3">
              <input
                type="radio"
                name="successor"
                value={id}
                required
                checked={form?.successor === id}
                class="size-5 shrink-0 accent-primary"
              />
              <span class="min-w-0 wrap-break-word">{name}</span>
            </label>
          {/each}
        </fieldset>
      {/if}
      <Button type="submit" class="w-full">
        {#if lastHead}
          {m['step-down.ask']()}
        {:else if data.expected === 'closes'}
          {m['step-down.submit-closes']()}
        {:else}
          {m['step-down.submit']()}
        {/if}
      </Button>
    </form>
  {/if}

  <a
    href={resolve('/households/[household]', params)}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['settings.back']()}
  </a>
</main>
