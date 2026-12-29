<script lang="ts">
  import AccessibilityLink from '#lib/components/AccessibilityLink.svelte';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { afterSignIn, onTheWayBack } from '#lib/after-sign-in.js';
  import ChildrenHere from '#lib/components/ChildrenHere.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import LanguageChoice from '#lib/components/LanguageChoice.svelte';
  import Logo from '#lib/components/Logo.svelte';
  import SmallLink from '#lib/components/SmallLink.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance } from '#lib/enhance.js';
  import { usePasskeys } from '#lib/hooks/use-passkeys.svelte.js';
  import { useSignInSteps } from '#lib/hooks/use-sign-in-steps.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  const passkeys = usePasskeys();
  const steps = useSignInSteps(() => form);

  /** Signs in with a passkey, then goes where a password sign-in goes. */
  async function signInWithPasskey() {
    await passkeys.signIn(afterSignIn(page.url));
    if (passkeys.outcome === 'suspended') await goto(resolve('/suspended'));
  }

  /** Going on with a password replaces what a passkey's failure said. */
  const continueWithPassword: typeof steps.toPassword = (input) => {
    passkeys.clear();
    return steps.toPassword(input);
  };

  /** The error code of a failed sign-in, in words (CODE-13). */
  const problem = $derived.by(() => {
    if (passkeys.outcome === 'not-signed') {
      return passkeys.notAccepted ? m['sign-in.passkey-refused']() : m['sign-in.passkey-failed']();
    }
    const { answer } = steps;
    if (!answer?.error)
      return data.childGone && !steps.moved ? m['change-child.gone']() : undefined;
    if (answer.error === 'incorrect') return m['sign-in.incorrect']();
    if (answer.error === 'unverified') return m['sign-in.unverified']();
    const seconds = answer.seconds ?? 0;
    return seconds < 60
      ? m['sign-in.wait-seconds']({ count: seconds })
      : m['sign-in.wait-minutes']({ count: Math.ceil(seconds / 60) });
  });
</script>

<svelte:head>
  <title>{m['sign-in.title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  <Logo shape="under" class="h-28 max-w-full self-center" />
  <h1 class="text-2xl font-semibold">{m['sign-in.title']()}</h1>

  {#if data.passwordChanged && !steps.moved}
    <p role="status">{m['sign-in.password-changed']()}</p>
  {:else if data.passkeyAdded && !steps.moved}
    <p role="status">{m['sign-in.passkey-added']()}</p>
  {:else if data.accountDeleted && !steps.moved}
    <p role="status">{m['sign-in.account-deleted']()}</p>
  {/if}

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#key passkeys.attempts}
      {#if problem}
        <ErrorSummary heading={m['sign-in.failed']()} message={problem} />
      {/if}
    {/key}
  {/key}

  {#if data.children.length > 0}
    <!-- Whoever holds the device sees these names (ADR-0010 §7, clarification). -->
    <section aria-labelledby="children-here" class="flex flex-col gap-3 rounded-lg bg-muted p-4">
      <h2 id="children-here" class="font-semibold">{m['change-child.title']()}</h2>
      <ChildrenHere resting={data.children} />
    </section>
  {:else if data.mayChangeChild}
    <!-- A child still using the device goes back to who is (ADR-0010 §7, clarification). -->
    <a
      href={resolve('/change-child')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['change-child.title']()}
    </a>
  {/if}

  {#if steps.step === 'email'}
    <!-- Passkeys first, where the browser has them (ADR-0010 §1, ADR-0011 §6). -->
    {#if data.flags.passkeys && passkeys.supported}
      <Button type="button" class="w-full" onclick={signInWithPasskey}>
        {m['sign-in.passkey']()}
      </Button>
      <p class="text-center text-sm text-muted-foreground">{m['sign-in.or-email']()}</p>
    {/if}

    <form method="POST" use:enhance={continueWithPassword} class="flex flex-col gap-4">
      <div class="flex flex-col gap-2">
        <Label for="email">{m['sign-in.email']()}</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autocomplete="username"
          spellcheck="false"
          enterkeyhint="next"
          required
          autofocus={steps.moved}
          bind:value={steps.typed}
        />
      </div>
      <!-- The passkey's is the main button, unless the browser has none. Until that is known this one
           has its quiet look already, so it doesn't change colour as the page opens. -->
      <Button
        type="submit"
        variant={data.flags.passkeys && passkeys.supported !== false ? 'outline' : 'default'}
        class="mt-2 w-full"
      >
        {m['sign-in.continue']()}
      </Button>
    </form>
  {:else}
    <form method="POST" use:enhance class="flex flex-col gap-4">
      <div class="flex flex-col gap-2">
        <Label for="email">{m['sign-in.email']()}</Label>
        <div class="flex flex-wrap gap-2">
          <!-- In the form, so password managers fill in and save both (UI-14). -->
          <Input
            id="email"
            name="email"
            type="email"
            autocomplete="username"
            readonly
            class="flex-1 basis-40 bg-muted!"
            value={steps.email}
          />
          <!-- Of a form of its own, so Enter in the password signs in. -->
          <Button
            type="submit"
            form="change-email"
            name="change"
            variant="outline"
            aria-label={m['sign-in.change-email']()}
          >
            {m['sign-in.change']()}
          </Button>
        </div>
      </div>
      <div class="flex flex-col gap-2">
        <Label for="password">{m['sign-in.password']()}</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autocomplete="current-password"
          required
          autofocus={steps.moved && !problem}
        />
      </div>
      <Button type="submit" class="mt-2 w-full">{m['sign-in.submit']()}</Button>
    </form>
    <form id="change-email" method="POST" use:enhance={steps.toEmail} class="hidden">
      <input type="hidden" name="email" value={steps.email} />
    </form>
  {/if}

  <!-- Two next to each other, where they fit (ADR-0048). -->
  <div class="flex flex-wrap gap-x-4">
    {#if data.flags['password-reset']}
      <SmallLink
        href={onTheWayBack(resolve('/forgot-password'), page.url)}
        text={m['sign-in.forgot-password']()}
      />
    {/if}
    <SmallLink
      href={onTheWayBack(resolve('/sign-in/device'), page.url)}
      text={m['sign-in.device']()}
    />
    {#if data.flags['children-accounts']}
      <SmallLink
        href={onTheWayBack(resolve('/sign-in/device?child'), page.url)}
        text={m['sign-in.child-device']()}
      />
    {/if}
    {#if data.flags.onboarding}
      <SmallLink href={resolve('/sign-up')} text={m['sign-in.create-household']()} />
    {/if}
  </div>
  {#if data.flags['choose-language']}
    <LanguageChoice action={onTheWayBack(resolve('/language'), page.url)} current={data.language} />
  {/if}
  <AccessibilityLink href={data.accessibility} quiet />
</main>
