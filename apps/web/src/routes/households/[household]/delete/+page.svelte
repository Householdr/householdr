<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { confirmFirst } from '#lib/after-sign-in.js';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useHouseholdDeletion } from '#lib/hooks/use-household-deletion.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  const deletion = useHouseholdDeletion(() => data);

  /** What the last form did, for the status message (UI-12). */
  const status = $derived.by(() => {
    if (form?.done === 'agreed') return m['household-deletion.agreed']();
    return form?.done === 'cancelled' ? m['household-deletion.cancelled']() : '';
  });
</script>

<svelte:head>
  <title>{m['household-deletion.page-title']({ household: data.household })}</title>
</svelte:head>

{#snippet cancel()}
  <form method="POST" action="?/cancel" use:enhance={deletion.send} class="wide-on-phone">
    <Button type="submit" variant="outline" class="wide-on-phone">
      {m['household-deletion.cancel']()}
    </Button>
  </form>
{/snippet}

<main class="page">
  <PageHeader
    title={m['household-deletion.title']({ household: data.household })}
    trail={[
      sectionLink('household', params.household),
      {
        href: resolve('/households/[household]/settings', { household: params.household }),
        text: m['settings.title'](),
      },
    ]}
    {status}
  />

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.changed}
      <ErrorSummary
        heading={m['household-deletion.failed']()}
        message={m['household-deletion.changed']()}
      />
    {/if}
  {/key}

  <Card>
    <p>
      {data.alone ? m['household-deletion.intro-alone']() : m['household-deletion.intro']()}
    </p>
    <p>
      {data.alone ? m['household-deletion.after-alone']() : m['household-deletion.after']()}
    </p>
    <p class="font-medium wrap-break-word">{deletion.when}</p>

    {#if !data.agreed}
      <!-- Alone, there is nobody to tell (ADR-0036 §2). -->
      {#if !data.alone}
        <p>
          {data.step === 'start'
            ? m['household-deletion.told']()
            : m['household-deletion.untold']()}
        </p>
      {/if}
      {#if data.confirm}
        <!-- Agreeing needs a recent sign-in (ADR-0010 §6); the security page says so. -->
        <p>{m['remove.confirm']()}</p>
        <Button
          href={resolve(confirmFirst('delete-household', page.url.pathname))}
          class="wide-on-phone"
        >
          {m['remove.confirm-link']()}
        </Button>
      {:else}
        <div class="flex flex-wrap gap-2">
          <form method="POST" action="?/agree" use:enhance={deletion.send} class="wide-on-phone">
            <!-- What this page says agreeing does: if that has changed, the page is shown again. -->
            <input type="hidden" name="step" value={data.step} />
            <Button type="submit" variant="destructive" class="wide-on-phone">
              {deletion.submit}
            </Button>
          </form>
          {#if data.started}
            {@render cancel()}
          {:else}
            <Button
              href={resolve('/households/[household]/settings', { household: params.household })}
              variant="outline"
              class="wide-on-phone"
            >
              {m['cancel']()}
            </Button>
          {/if}
        </div>
      {/if}
    {/if}

    <!-- Beside the button to agree, where that is there. -->
    {#if data.started && (data.agreed || data.confirm)}
      {@render cancel()}
    {/if}
  </Card>
</main>
