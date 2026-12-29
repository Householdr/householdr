<script lang="ts">
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useHouseholdDeletion } from '#lib/hooks/use-household-deletion.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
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

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold wrap-break-word">
    {m['household-deletion.title']({ household: data.household })}
  </h1>

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.changed}
      <ErrorSummary
        heading={m['household-deletion.failed']()}
        message={m['household-deletion.changed']()}
      />
    {/if}
  {/key}

  <p role="status" class="empty:hidden">{status}</p>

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
        {data.step === 'start' ? m['household-deletion.told']() : m['household-deletion.untold']()}
      </p>
    {/if}
    {#if data.confirm}
      <!-- Agreeing needs a recent sign-in (ADR-0010 §6); the security page says so. -->
      <p>{m['remove.confirm']()}</p>
      <a
        href={resolve('/security?confirm=delete-household')}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['remove.confirm-link']()}
      </a>
    {:else}
      <form method="POST" action="?/agree" use:enhance={deletion.send}>
        <!-- What this page says agreeing does: if that has changed, the page is shown again. -->
        <input type="hidden" name="step" value={data.step} />
        <Button type="submit" variant="destructive" class="w-full">{deletion.submit}</Button>
      </form>
    {/if}
  {/if}

  {#if data.started}
    <form method="POST" action="?/cancel" use:enhance={deletion.send}>
      <Button type="submit" variant="outline" class="w-full">
        {m['household-deletion.cancel']()}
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
