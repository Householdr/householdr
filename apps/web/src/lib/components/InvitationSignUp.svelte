<script lang="ts">
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import PrivacyLink from '#lib/components/PrivacyLink.svelte';
  import WayIn from '#lib/components/WayIn.svelte';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { NativeSelect, NativeSelectOption } from '#lib/components/ui/native-select/index.js';
  import { enhance } from '#lib/enhance.js';
  import {
    useInvitationSignUp,
    type Joined,
    type JoinField,
    type JoinRefusal,
  } from '#lib/hooks/use-invitation-sign-up.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * Creating an account to join a household through an invitation (ADR-0010 §1, §5): the address
   * the sign-up link confirmed, the person's name and language, the instance's terms and
   * privacy policy if it has them, and a passkey or a password.
   */
  let {
    email,
    profile,
    languages,
    language,
    terms,
    privacy,
    twoFactorOffered,
    refused: sent,
    onjoined,
  }: {
    email: string;
    profile: string;
    languages: readonly string[];
    /** The one it starts with: the household's (ADR-0016 §2). */
    language: string;
    terms: string | null;
    privacy: string | null;
    /** Whether a head with a password could do what heads do here (ADR-0037 §1). */
    twoFactorOffered: boolean;
    /** What the form sent without JavaScript was refused for. */
    refused: JoinRefusal | undefined;
    onjoined: (as: Joined) => void;
  } = $props();
  // The profile and the offered languages don't change while the page is open.
  // svelte-ignore state_referenced_locally
  const join = useInvitationSignUp(profile, { languages, language }, sent, (as) => {
    onjoined(as);
  });
  const fields = join.fields;

  /** Why the server refused a field, in words (CODE-13). */
  const problems: Record<JoinField, () => string> = {
    name: m['invitation.invalid-name'],
    language: m['invitation.invalid-language'],
    terms: m['invitation.invalid-terms'],
  };
  const refused = $derived<{ id: string; problem: string }[]>([
    ...join.invalid.map((id) => ({ id, problem: problems[id]() })),
    ...(join.passwordProblem ? [{ id: 'password', problem: join.passwordProblem }] : []),
  ]);
  const problemOf = (field: JoinField) =>
    join.invalid.includes(field) ? problems[field]() : undefined;

  /** A field's own attributes for its problem, if the server refused it (UI-10). */
  const problemAttributes = (field: JoinField) => {
    const refusedHere = join.invalid.includes(field);
    return {
      'aria-invalid': refusedHere || undefined,
      'aria-describedby': refusedHere ? `${field}-problem` : undefined,
    };
  };
</script>

{#if join.outcome === 'expired'}
  <!-- The sign-up link stopped working while the form was filled in: a new one starts again. -->
  <ErrorSummary heading={m['invitation.failed']()} message={m['invitation.sign-up-expired']()} />
  <a
    href={resolve('/sign-up?next=invitation')}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['invitation.ask-again']()}
  </a>
{:else if join.outcome === 'invitation'}
  <ErrorSummary heading={m['invitation.failed']()} message={m['invitation.expired']()} />
{:else}
  <p class="wrap-break-word">{m['invitation.confirmed']({ email })}</p>

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key join.attempts}
    {#if join.outcome === 'invalid'}
      <ErrorSummary
        heading={m['invitation.failed']()}
        message={m['invitation.check']()}
        fields={refused}
      />
    {:else if join.outcome === 'wait'}
      <ErrorSummary heading={m['invitation.failed']()} message={m['way-in.later']()} />
    {:else if join.outcome === 'not-created'}
      <ErrorSummary heading={m['invitation.failed']()} message={m['invitation.not-created']()} />
    {/if}
  {/key}

  <form method="POST" action="?/create" use:enhance={join.submit} class="flex flex-col gap-4">
    <div class="flex flex-col gap-2">
      <Label for="name">{m['invitation.your-name']()}</Label>
      <Input
        id="name"
        name="name"
        autocomplete="name"
        required
        maxlength={100}
        bind:value={fields.name}
        {...problemAttributes('name')}
      />
      <FieldProblem id="name-problem" problem={problemOf('name')} />
    </div>
    <div class="flex flex-col gap-2">
      <Label for="language">{m['invitation.your-language']()}</Label>
      <NativeSelect
        id="language"
        name="language"
        class="w-full"
        required
        bind:value={fields.language}
        {...problemAttributes('language')}
      >
        {#each join.languageOptions as language (language.code)}
          <NativeSelectOption value={language.code} lang={language.code}>
            {language.name}
          </NativeSelectOption>
        {/each}
      </NativeSelect>
      <FieldProblem id="language-problem" problem={problemOf('language')} />
    </div>
    {#if terms}
      <!-- The founding head's own box and link, in the same words (ADR-0010 §1, clarification). -->
      <div class="flex flex-col gap-1">
        <!-- The label around the box makes the whole line its target (UI-8). -->
        <label class="flex min-h-11 items-center gap-3">
          <input
            id="terms"
            name="terms"
            type="checkbox"
            class="size-5 shrink-0 accent-primary"
            required
            bind:checked={fields.terms}
            {...problemAttributes('terms')}
          />
          {m['household-setup.terms']()}
        </label>
        <a
          href={terms}
          target="_blank"
          rel="external noopener noreferrer"
          class="flex min-h-11 items-center self-start underline underline-offset-4"
        >
          {m['household-setup.read-terms']()}
        </a>
        <FieldProblem id="terms-problem" problem={problemOf('terms')} />
      </div>
    {/if}
    <PrivacyLink href={privacy} />
    <WayIn
      wayIn={join.wayIn}
      {email}
      passkeyLabel={m['invitation.join-with-passkey']()}
      passwordLabel={m['invitation.join-with-password']()}
      problem={join.passwordProblem}
      warning={twoFactorOffered ? undefined : m['security.password-no-two-factor']()}
    />
  </form>
{/if}
