<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import HouseholdFields from '#lib/components/HouseholdFields.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { refusedFields, useHouseholdFields } from '#lib/hooks/use-household-fields.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { trailStart } from '#lib/sections.js';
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

<main class="page">
  <PageHeader title={m['new-household.title']()} trail={[trailStart(data.trailFrom)]} />

  <Card>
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
        <Button type="submit" class="wide-on-phone">{m['new-household.create']()}</Button>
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
        <Button href={resolve('/security')} class="wide-on-phone">
          {m['household.two-factors-link']()}
        </Button>
      {/if}
    {/if}
  </Card>
</main>
