<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import AskGuardians from '#lib/components/AskGuardians.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useOneSubmit } from '#lib/hooks/use-one-submit.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { trailStart } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  // A refusal shows with the page loaded again: what deleting does may have just changed.
  const submit = useOneSubmit()(({ update }) => update({ refreshAll: true }));
  const name = $derived(data.name);
</script>

<svelte:head>
  <title>{m['child-deletion.page-title']({ name })}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['child-deletion.title']({ name })}
    trail={[
      trailStart(data.trailFrom),
      { href: resolve('/account'), text: m['account.title']() },
      { href: resolve('/children'), text: m['children.title']() },
    ]}
  />

  <Card>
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
          <Button type="submit" class="wide-on-phone">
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
        <Button href={resolve('/security?confirm=delete-child-account')} class="wide-on-phone">
          {m['remove.confirm-link']()}
        </Button>
      {:else}
        <form method="POST" use:enhance={submit}>
          <!-- What this page says deleting does: if that has changed, the page is shown again. -->
          <input type="hidden" name="expected" value={data.expected} />
          <input type="hidden" name="shownAgain" value={form?.shownAgain ?? 0} />
          <div class="flex flex-wrap gap-2">
            <Button type="submit" variant="destructive" class="wide-on-phone">
              <span class="min-w-0 wrap-anywhere whitespace-normal">
                {m['child-deletion.title']({ name })}
              </span>
            </Button>
            <Button href={resolve('/children')} variant="outline" class="wide-on-phone">
              {m['cancel']()}
            </Button>
          </div>
        </form>
      {/if}
    {/if}
  </Card>
</main>
