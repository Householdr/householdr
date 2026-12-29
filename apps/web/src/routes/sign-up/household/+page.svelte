<script lang="ts">
  import { resolve } from '$app/paths';
  import AppCode from '#lib/components/AppCode.svelte';
  import AppSetup from '#lib/components/AppSetup.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import HouseholdFields from '#lib/components/HouseholdFields.svelte';
  import PrivacyLink from '#lib/components/PrivacyLink.svelte';
  import RecoveryCodes from '#lib/components/RecoveryCodes.svelte';
  import WayIn from '#lib/components/WayIn.svelte';
  import { enhance } from '#lib/enhance.js';
  import { refusedFields } from '#lib/hooks/use-household-fields.svelte.js';
  import { useHouseholdSetup } from '#lib/hooks/use-household-setup.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  // The offered languages are the instance's, and the form starts with the one they chose, or with
  // what came back without JavaScript: none of it changes while the page is open.
  // svelte-ignore state_referenced_locally
  const setup = useHouseholdSetup(
    data.languages,
    data.chosenLanguage,
    data.setup,
    form && 'refused' in form ? form.refused : undefined,
    (form && 'recoveryCodes' in form && form.recoveryCodes) || null,
  );
  const refused = $derived([
    ...refusedFields(setup.invalid),
    ...(setup.passwordProblem ? [{ id: 'password', problem: setup.passwordProblem }] : []),
    ...(setup.codeProblem ? [{ id: 'setup-code', problem: setup.codeProblem }] : []),
  ]);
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
            fields={refused}
          />
        {:else if setup.outcome === 'wait'}
          <ErrorSummary heading={m['household-setup.failed']()} message={m['way-in.later']()} />
        {:else if setup.outcome === 'not-created'}
          <ErrorSummary
            heading={m['household-setup.failed']()}
            message={m['household-setup.not-created']()}
          />
        {/if}
      {/key}

      <form method="POST" action="?/create" use:enhance={setup.submit} class="flex flex-col gap-8">
        <HouseholdFields
          household={setup.household}
          invalid={setup.invalid}
          terms={data.terms}
          ownLanguage
        />

        <div class="flex flex-col gap-4">
          <PrivacyLink href={data.privacy} />
          <WayIn
            wayIn={setup.wayIn}
            email={data.email}
            passkeyLabel={m['household-setup.create']()}
            passwordLabel={m['household-setup.create-with-password']()}
            problem={setup.passwordProblem}
            noPassword={setup.setup ? undefined : m['household-setup.no-password']()}
            passwordIntro={m['household-setup.password-intro']()}
          >
            {#if setup.setup}
              <h2 class="font-semibold">{m['security.setup']()}</h2>
              <AppSetup setup={setup.setup}>
                <!-- The setup the page shows: the server keeps nothing until there is an account. -->
                <input type="hidden" name="sealed" value={setup.setup.sealed} />
                <AppCode problem={setup.codeProblem} />
              </AppSetup>
            {/if}
          </WayIn>
        </div>
      </form>
    {/if}
  {/if}
</main>
