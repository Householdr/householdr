<script lang="ts">
  import { resolve } from '$app/paths';
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useFormerHouseholds } from '#lib/hooks/use-former-households.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { trailStart } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  const former = useFormerHouseholds(
    () => data,
    () => form ?? undefined,
  );
</script>

<svelte:head>
  <title>{m['account.former-page-title']()}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['account.former-title']()}
    trail={[trailStart(data.trailFrom), { href: resolve('/account'), text: m['account.title']() }]}
  />
  <Card>
    {#key form}
      {#if former.problem}
        <ErrorSummary heading={m['account.former-failed']()} message={former.problem} />
        <!-- The choice as saved now, to compare with the one still in the form (ADR-0019 §5). -->
        {#if former.now}
          <p class="rounded-lg bg-muted p-4 wrap-break-word">{former.now}</p>
        {/if}
      {/if}
    {/key}
    <p role="status" class="wrap-break-word empty:hidden">{former.saved}</p>
    <p>
      {former.households.length > 0 ? m['account.former-intro']() : m['account.former-none']()}
    </p>
    {#each former.households as household (household.member)}
      <form
        method="POST"
        use:enhance={former.save}
        class="flex flex-col gap-4 not-first:border-t not-first:pt-4"
      >
        <input type="hidden" name="household" value={household.householdId} />
        <input type="hidden" name="member" value={household.member} />
        <input type="hidden" name="version" value={household.version} />
        <fieldset
          aria-describedby="until-{household.member}"
          class="flex min-w-0 flex-col gap-2 wrap-break-word"
        >
          <legend class="mb-2 font-semibold wrap-anywhere">{household.legend}</legend>
          <p id="until-{household.member}" class="text-sm text-muted-foreground">
            {household.until}
          </p>
          {#each household.options as option (option.value)}
            <!-- The label around the radio makes the whole line its target (UI-8). -->
            <label class="flex min-h-11 items-center gap-3">
              <input
                type="radio"
                name="shownAs"
                value={option.value}
                checked={option.checked}
                class="size-5 shrink-0 accent-primary"
              />
              <span class="min-w-0 wrap-break-word">{option.label}</span>
            </label>
          {/each}
        </fieldset>
        <!-- Described by the day too, which tells two stays in one household apart. -->
        <Button
          type="submit"
          variant="outline"
          class="wide-on-phone"
          aria-describedby="until-{household.member}"
        >
          <span class="min-w-0 wrap-break-word">{household.save}</span>
        </Button>
      </form>
    {/each}
  </Card>
</main>
