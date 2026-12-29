<script lang="ts">
  import AccessibilityLink from '#lib/components/AccessibilityLink.svelte';
  import type { SubmitFunction } from '$app/forms';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { afterSignIn, onTheWayBack } from '#lib/after-sign-in.js';
  import ChildrenHere from '#lib/components/ChildrenHere.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import LanguageChoice from '#lib/components/LanguageChoice.svelte';
  import Logo from '#lib/components/Logo.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance } from '#lib/enhance.js';
  import { usePasskeys } from '#lib/hooks/use-passkeys.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  const passkeys = usePasskeys();

  /** Signs in with a passkey, then goes where a password sign-in goes. */
  async function signInWithPasskey() {
    await passkeys.signIn(afterSignIn(page.url));
    if (passkeys.outcome === 'suspended') await goto(resolve('/suspended'));
  }

  /** A password sign-in replaces what a passkey's failure said. */
  const signInWithPassword: SubmitFunction = () => {
    passkeys.clear();
  };

  /** The error code of a failed sign-in, in words (CODE-13). */
  const problem = $derived.by(() => {
    if (passkeys.outcome === 'not-signed') {
      return passkeys.notAccepted ? m['sign-in.passkey-refused']() : m['sign-in.passkey-failed']();
    }
    if (!form) return data.childGone ? m['change-child.gone']() : undefined;
    if (form.error === 'incorrect') return m['sign-in.incorrect']();
    if (form.error === 'unverified') return m['sign-in.unverified']();
    const seconds = form.seconds ?? 0;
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

  {#if data.passwordChanged && !form}
    <p role="status">{m['sign-in.password-changed']()}</p>
  {:else if data.passkeyAdded && !form}
    <p role="status">{m['sign-in.passkey-added']()}</p>
  {:else if data.accountDeleted && !form}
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

  <!-- Passkeys first, where the browser has them (ADR-0010 §1, ADR-0011 §6). -->
  {#if data.flags.passkeys && passkeys.supported}
    <Button type="button" class="w-full" onclick={signInWithPasskey}>
      {m['sign-in.passkey']()}
    </Button>
    <p class="text-center text-sm text-muted-foreground">{m['sign-in.or-password']()}</p>
  {/if}

  <form method="POST" use:enhance={signInWithPassword} class="flex flex-col gap-4">
    <div class="flex flex-col gap-2">
      <Label for="email">{m['sign-in.email']()}</Label>
      <Input
        id="email"
        name="email"
        type="email"
        autocomplete="username"
        required
        value={form?.email ?? ''}
      />
    </div>
    <div class="flex flex-col gap-2">
      <Label for="password">{m['sign-in.password']()}</Label>
      <Input
        id="password"
        name="password"
        type="password"
        autocomplete="current-password"
        required
      />
    </div>
    <Button type="submit" class="mt-2 w-full">{m['sign-in.submit']()}</Button>
  </form>

  <a
    href={onTheWayBack(resolve('/sign-in/device'), page.url)}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['sign-in.device']()}
  </a>
  {#if data.flags['children-accounts']}
    <a
      href={onTheWayBack(resolve('/sign-in/device?child'), page.url)}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['sign-in.child-device']()}
    </a>
  {/if}
  {#if data.flags['password-reset']}
    <a
      href={onTheWayBack(resolve('/forgot-password'), page.url)}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['sign-in.forgot-password']()}
    </a>
  {/if}
  {#if data.flags.onboarding}
    <a
      href={resolve('/sign-up')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['sign-in.create-household']()}
    </a>
  {/if}
  <AccessibilityLink href={data.accessibility} />
  {#if data.flags['choose-language']}
    <LanguageChoice action={onTheWayBack(resolve('/language'), page.url)} current={data.language} />
  {/if}
</main>
