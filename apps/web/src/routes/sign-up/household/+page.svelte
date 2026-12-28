<script lang="ts">
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import HouseholdFields from '#lib/components/HouseholdFields.svelte';
  import PrivacyLink from '#lib/components/PrivacyLink.svelte';
  import RecoveryCodes from '#lib/components/RecoveryCodes.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { refusedFields } from '#lib/hooks/use-household-fields.svelte.js';
  import { useHouseholdSetup } from '#lib/hooks/use-household-setup.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  // The offered languages are the instance's, and the form starts with the one they chose: neither
  // changes while the page is open.
  // svelte-ignore state_referenced_locally
  const setup = useHouseholdSetup(data.languages, data.chosenLanguage);

  function create(event: SubmitEvent) {
    event.preventDefault();
    void setup.create();
  }
</script>

<svelte:head>
  <title>{m['household-setup.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  {#if setup.recoveryCodes}
    <RecoveryCodes
      codes={setup.recoveryCodes}
      level={1}
      next={{
        href: resolve(data.flags.walkthrough ? '/how-it-works' : '/'),
        text: m['recovery-codes.continue'](),
      }}
    />
  {:else}
    <h1 class="text-2xl font-semibold">{m['household-setup.title']()}</h1>

    {#if !data.email}
      <p>{m['household-setup.expired']()}</p>
      <a
        href={resolve('/sign-up')}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['household-setup.ask-again']()}
      </a>
    {:else if setup.outcome === 'expired'}
      <!-- The link stopped working while the form was filled in: a new one starts again. -->
      <ErrorSummary
        heading={m['household-setup.failed']()}
        message={m['household-setup.expired']()}
      />
      <a
        href={resolve('/sign-up')}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['household-setup.ask-again']()}
      </a>
    {:else}
      <p class="wrap-break-word">{m['household-setup.confirmed']({ email: data.email })}</p>
      <p>{m['household-setup.intro']()}</p>

      <!-- A new summary for every attempt, so it takes the focus again. -->
      {#key setup.attempts}
        {#if setup.outcome === 'invalid'}
          <ErrorSummary
            heading={m['household-setup.failed']()}
            message={m['household-setup.check']()}
            fields={refusedFields(setup.invalid)}
          />
        {:else if setup.outcome === 'not-created'}
          <ErrorSummary
            heading={m['household-setup.failed']()}
            message={m['household-setup.not-created']()}
          />
        {/if}
      {/key}

      <form method="POST" onsubmit={create} class="flex flex-col gap-8">
        <HouseholdFields
          household={setup.household}
          invalid={setup.invalid}
          terms={data.terms}
          ownLanguage
        />

        <div class="flex flex-col gap-4">
          <PrivacyLink href={data.privacy} />
          <p>{m['household-setup.passkey']()}</p>
          <!-- Only a browser that can make the passkey gets the button (PRIN-5); others are told,
             with JavaScript off as well as without passkeys. -->
          {#if setup.supported}
            <Button type="submit" class="w-full">{m['household-setup.create']()}</Button>
          {:else if setup.supported === false}
            <p>{m['household-setup.unsupported']()}</p>
          {/if}
          <noscript><p>{m['household-setup.unsupported']()}</p></noscript>
        </div>
      </form>
    {/if}
  {/if}
</main>
