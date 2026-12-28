<script lang="ts">
  import { resolve } from '$app/paths';
  import AskGuardians from '#lib/components/AskGuardians.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useOneSubmit } from '#lib/hooks/use-one-submit.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  // A refusal shows with the page loaded again: what deleting does may have just changed.
  const submit = useOneSubmit()(({ update }) => update({ refreshAll: true }));
  const name = $derived(data.name);
</script>

<svelte:head>
  <title>{m['child-deletion.page-title']({ name })}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold wrap-anywhere">{m['child-deletion.title']({ name })}</h1>

  {#if data.refused === 'all-agree'}
    <!-- A new summary for every attempt, so it takes the focus again. -->
    {#key form}
      {#if form?.later}
        <ErrorSummary
          heading={m['guardian-requests.not-asked']()}
          message={m['guardian-requests.later']()}
        />
      {/if}
    {/key}
    <p class="wrap-anywhere">{m['guardian-requests.deletes']({ name })}</p>
    {#if data.unguardedElsewhere}
      <p class="font-medium wrap-anywhere">{m['child-deletion.unguarded-elsewhere']({ name })}</p>
    {/if}
    <AskGuardians linked asked={data.asked} confirm={data.confirm}>
      <form method="POST" use:enhance={submit}>
        <input type="hidden" name="ask" value="yes" />
        <Button type="submit" class="h-auto min-h-11 w-full">
          <span class="min-w-0 whitespace-normal">{m['guardian-requests.ask']()}</span>
        </Button>
      </form>
    </AskGuardians>
  {:else if data.refused === 'by-operator'}
    <p>{m['child-deletion.by-operator']()}</p>
  {:else if data.refused === 'taking-over'}
    <p class="wrap-anywhere">{m['children.not-while-taking-over']({ name })}</p>
  {:else}
    <!-- A new summary for every attempt, so it takes the focus again. -->
    {#key form}
      {#if form}
        <ErrorSummary
          heading={m['child-deletion.failed']()}
          message={form.last ? m['child-deletion.changed-last']() : m['child-deletion.changed']()}
        />
      {/if}
    {/key}

    <p class="wrap-anywhere">{m['child-deletion.intro']({ name })}</p>
    {#each data.households as household, index (index)}
      <p class="wrap-anywhere">{m['child-deletion.stays']({ name, household })}</p>
    {/each}
    <!-- A warning, which stops nothing (ADR-0010 §10, clarification). -->
    {#if data.unguardedElsewhere}
      <p class="font-medium wrap-anywhere">{m['child-deletion.unguarded-elsewhere']({ name })}</p>
    {/if}

    {#if data.confirm}
      <!-- This needs a recent sign-in (ADR-0010 §6); the security page says so. -->
      <p>{m['remove.confirm']()}</p>
      <a
        href={resolve('/security?confirm=delete-child-account')}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['remove.confirm-link']()}
      </a>
    {:else}
      <form method="POST" use:enhance={submit}>
        <!-- What this page says deleting does: if that has changed, the page is shown again. -->
        <input type="hidden" name="expected" value={data.expected} />
        <input type="hidden" name="shownAgain" value={form?.shownAgain ?? 0} />
        <Button type="submit" variant="destructive" class="h-auto min-h-11 w-full">
          <span class="min-w-0 wrap-anywhere whitespace-normal">
            {m['child-deletion.title']({ name })}
          </span>
        </Button>
      </form>
    {/if}
  {/if}

  <a
    href={resolve('/children')}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['children.title']()}
  </a>
</main>
