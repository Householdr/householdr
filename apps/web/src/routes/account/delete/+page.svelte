<script lang="ts">
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useAccountDeletion } from '#lib/hooks/use-account-deletion.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  const deletion = useAccountDeletion(() => data);
  /** The choice the form shows: what was sent when it was refused, "Former member" otherwise. */
  const chosen = $derived(form?.shownAs ?? 'former member');
</script>

<svelte:head>
  <title>{m['account-deletion.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['account-deletion.title']()}</h1>

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.problem}
      <ErrorSummary
        heading={m['account-deletion.failed']()}
        message={deletion.problem(form.problem, form.last)}
      />
    {/if}
  {/key}

  <p>{m['account-deletion.intro']()}</p>

  {#if deletion.households.length > 0}
    <section aria-labelledby="households-title" class="flex flex-col gap-4">
      <h2 id="households-title" class="text-lg font-semibold">
        {m['account-deletion.households']()}
      </h2>
      <ul class="flex list-disc flex-col gap-2 pl-5">
        {#each deletion.households as effect, index (index)}
          <li class="wrap-anywhere">{effect}</li>
        {/each}
      </ul>
      {#if deletion.passes}
        <p>{m['account-deletion.successor']()}</p>
      {/if}
      <!-- Neither holds for a household that closes: no one is left in it. -->
      {#if deletion.goesOn}
        <p>{m['account-deletion.history']()}</p>
        <p>{m['account-deletion.told']()}</p>
      {/if}
    </section>
  {/if}

  {#if deletion.profiles.length > 0}
    <!-- A child doesn't leave a household (ADR-0010 §10, clarification). -->
    <section aria-labelledby="profiles-title" class="flex flex-col gap-4">
      <h2 id="profiles-title" class="text-lg font-semibold">
        {m['account-deletion.households']()}
      </h2>
      {#each deletion.profiles as { stays, warning }, index (index)}
        <p class="wrap-anywhere">{stays}</p>
        {#if warning}
          <p class="font-medium wrap-anywhere">{warning}</p>
        {/if}
      {/each}
    </section>
  {/if}

  <!-- A warning, which stops nothing (ADR-0010 §10, clarification). -->
  {#each deletion.children as warning, index (index)}
    <p class="font-medium wrap-anywhere">{warning}</p>
  {/each}

  {#if data.agreed}
    <p>{m['account-deletion.agreement']()}</p>
  {/if}

  {#if data.leftBefore}
    <div class="flex flex-col">
      <p>{m['account-deletion.left-before']()}</p>
      <a
        href={resolve('/account/former-households')}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['account-deletion.left-before-link']()}
      </a>
    </div>
  {/if}
  {#if data.exportWaits}
    <p>{m['account-deletion.export']()}</p>
  {/if}

  {#if data.waitDays}
    <!-- After a recovery with a code (ADR-0030 §2). -->
    <p>{m['recovery-wait.action']({ count: data.waitDays })}</p>
  {:else if data.confirm}
    <!-- Deleting the account needs a recent sign-in (ADR-0010 §6); the security page says so. -->
    <p>{m['remove.confirm']()}</p>
    <a
      href={resolve('/security?confirm=delete-account')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['remove.confirm-link']()}
    </a>
  {:else}
    <form method="POST" use:enhance={deletion.send} class="flex flex-col gap-6">
      <!-- What this page says deleting does: if that has changed, the page is shown again. -->
      <input type="hidden" name="expected" value={data.expected} />
      <input type="hidden" name="shownAgain" value={form?.shownAgain ?? 0} />
      {#if deletion.goesOn}
        <fieldset class="flex min-w-0 flex-col gap-2" aria-describedby="shown-as-hint">
          <legend class="mb-2 font-semibold">{m['account-deletion.shown-as']()}</legend>
          {#each deletion.options as option (option.value)}
            <!-- The label around the radio makes the whole line its target (UI-8). -->
            <label class="flex min-h-11 items-center gap-3">
              <input
                type="radio"
                name="shownAs"
                value={option.value}
                required
                checked={chosen === option.value}
                class="size-5 shrink-0 accent-primary"
              />
              <span class="min-w-0 wrap-break-word">{option.label}</span>
            </label>
          {/each}
          <p id="shown-as-hint" class="mt-2 text-sm text-muted-foreground">
            {m['leave.shown-as-hint']()}
          </p>
        </fieldset>
      {:else}
        <input type="hidden" name="shownAs" value="former member" />
      {/if}
      <Button type="submit" variant="destructive" class="w-full">
        {m['account-deletion.submit']()}
      </Button>
    </form>
  {/if}

  <a
    href={resolve('/account')}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['account-deletion.keep']()}
  </a>
</main>
