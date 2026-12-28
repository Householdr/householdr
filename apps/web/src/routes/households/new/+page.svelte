<script lang="ts">
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import HouseholdFields from '#lib/components/HouseholdFields.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { refusedFields, useHouseholdFields } from '#lib/hooks/use-household-fields.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  // The form starts with the account's name and language, or with what was entered when it was refused without
  // JavaScript; from then on it keeps what is entered.
  // svelte-ignore state_referenced_locally
  const household = useHouseholdFields(
    data.languages,
    data.locale,
    data.chosenLanguage,
    form?.values ?? { headName: data.form?.name ?? '' },
  );
  const invalid = $derived(form?.invalid ?? []);
</script>

<svelte:head>
  <title>{m['new-household.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['new-household.title']()}</h1>

  {#if data.form}
    <p>{m['household-setup.intro']()}</p>

    <!-- A new summary for every attempt, so it takes the focus again. -->
    {#key form}
      {#if invalid.length > 0}
        <ErrorSummary
          heading={m['household-setup.failed']()}
          message={m['household-setup.check']()}
          fields={refusedFields(invalid)}
        />
      {/if}
    {/key}

    <form method="POST" use:enhance class="flex flex-col gap-8">
      <!-- Which form this is: sent twice, it creates one household (ADR-0019 §6). -->
      <input type="hidden" name="key" value={data.form.key} />
      <HouseholdFields {household} {invalid} terms={data.form.terms} />
      <Button type="submit" class="w-full">{m['new-household.create']()}</Button>
    </form>
  {:else if data.waitDays}
    <p>{m['recovery-wait.action']({ count: data.waitDays })}</p>
  {:else}
    <p>
      {data.twoFactorOffered
        ? m['new-household.two-factors']()
        : m['new-household.two-factors-not-offered']()}
    </p>
    {#if data.twoFactorOffered}
      <a
        href={resolve('/security')}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['household.two-factors-link']()}
      </a>
    {/if}
  {/if}

  <a href={resolve('/')} class="flex min-h-11 items-center self-start underline underline-offset-4">
    {m['notification-settings.back']()}
  </a>
</main>
