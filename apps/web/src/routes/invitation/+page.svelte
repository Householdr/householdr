<script lang="ts">
  import type { SubmitFunction } from '$app/forms';
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import InvitationSignUp from '#lib/components/InvitationSignUp.svelte';
  import RecoveryCodes from '#lib/components/RecoveryCodes.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import type { Joined } from '#lib/hooks/use-invitation-sign-up.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form: sent }: PageProps = $props();
  const form = $derived(sent && 'error' in sent ? sent : undefined);
  /** What creating an account was refused for, sent without JavaScript. */
  const refused = $derived(sent && 'refused' in sent ? sent.refused : undefined);
  // Once someone joined with a new account: its recovery codes come first (ADR-0030 §1). Sent without
  // JavaScript, the page starts with them.
  // svelte-ignore state_referenced_locally
  let joined = $state.raw<Joined | undefined>(sent && 'joined' in sent ? sent.joined : undefined);

  /** Why joining didn't work, in words (CODE-13); an expired link shows as such instead. */
  const problem = $derived.by(() => {
    if (!data.invitation) return undefined;
    if (form?.error === 'member') {
      return m['invitation.member']({ household: data.invitation.household });
    }
    if (form?.error === 'for-an-adult') return m['invitation.for-an-adult']();
    if (form?.error === 'for-a-child') {
      return m['invitation.for-a-child']({ profile: data.invitation.profile });
    }
    if (form?.error === 'birth-date') return m['invitation.birth-date']();
    if (form?.error === 'not-allowed') return m['invitation.not-allowed']();
    return undefined;
  });

  let expired = $state<HTMLElement>();
  // After a refusal the page loads again, as without JavaScript (CODE-13): a link that expired or was
  // withdrawn in the meantime then shows as such, and that heading takes the focus (UI-7).
  const accept: SubmitFunction =
    () =>
    async ({ update }) => {
      await update({ refreshAll: true });
      expired?.focus();
    };
</script>

<svelte:head>
  <title>{m['invitation.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  {#if joined}
    <RecoveryCodes
      codes={joined.recoveryCodes}
      level={1}
      next={{
        href: data.flags.walkthrough
          ? resolve('/how-it-works')
          : resolve('/households/[household]', { household: joined.household }),
        text: m['recovery-codes.continue'](),
      }}
    />
  {:else if data.invitation && form?.error !== 'expired'}
    <h1 class="text-2xl font-semibold wrap-break-word">
      {m['invitation.title']({ household: data.invitation.household })}
    </h1>

    <!-- A new summary for every attempt, so it takes the focus again. -->
    {#key form}
      {#if problem}
        <ErrorSummary heading={m['invitation.failed']()} message={problem} />
      {/if}
    {/key}

    <p class="wrap-break-word">
      {m['invitation.invited']({
        household: data.invitation.household,
        profile: data.invitation.profile,
      })}
    </p>

    {#if data.signedIn}
      <form method="POST" action="?/accept" use:enhance={accept}>
        <Button type="submit" class="w-full">{m['invitation.accept']()}</Button>
      </form>
    {:else if data.signUp}
      <InvitationSignUp
        email={data.signUp.email}
        profile={data.invitation.profile}
        languages={data.signUp.languages}
        language={data.signUp.language}
        terms={data.signUp.terms}
        privacy={data.signUp.privacy}
        twoFactorOffered={data.signUp.twoFactorOffered}
        {refused}
        onjoined={(as: Joined) => {
          joined = as;
        }}
      />
    {:else if refused}
      <!-- The link that confirmed the address stopped working: a new one starts again. -->
      <ErrorSummary
        heading={m['invitation.failed']()}
        message={m['invitation.sign-up-expired']()}
      />
      <a
        href={resolve('/sign-up')}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['invitation.ask-again']()}
      </a>
    {:else}
      <p>{m['invitation.sign-in-first']()}</p>
      <a
        href={resolve('/sign-in?next=invitation')}
        class="inline-flex h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground"
      >
        {m['invitation.sign-in']()}
      </a>
      <!-- An account is created by confirming an address first (ADR-0010 §1, clarification); the
           link in that e-mail comes back here. -->
      <a
        href={resolve('/sign-up')}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['invitation.create-account']()}
      </a>
    {/if}
  {:else}
    <h1 tabindex="-1" bind:this={expired} class="text-2xl font-semibold">
      {m['invitation.title-expired']()}
    </h1>
    <p>{m['invitation.expired']()}</p>
    {#if data.signedIn}
      <a
        href={resolve('/')}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['error.start']()}
      </a>
    {/if}
  {/if}
</main>
