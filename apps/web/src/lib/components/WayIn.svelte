<script lang="ts">
  import type { Snippet } from 'svelte';
  import NewPassword from '#lib/components/NewPassword.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import type { useWayIn } from '#lib/hooks/use-way-in.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * The end of a form that creates an account: with a passkey, or a password instead (ADR-0010 §1),
   * and the button that sends it. Without JavaScript a browser can't make a passkey, so the password
   * is there at once, and the page says why.
   */
  let {
    wayIn,
    email,
    passkeyLabel,
    passwordLabel,
    problem,
    warning,
    noPassword,
    passwordIntro = m['way-in.password-intro'](),
    children,
  }: {
    wayIn: ReturnType<typeof useWayIn>;
    /** The account's address, for password managers. */
    email: string;
    /** What the button says with a passkey, and with a password. */
    passkeyLabel: string;
    passwordLabel: string;
    /** Why the password wasn't taken, in words. */
    problem: string | undefined;
    /** What to know before choosing a password, if anything. */
    warning?: string | undefined;
    /** Why there is no password to choose here, if there isn't. */
    noPassword?: string | undefined;
    /** What signing in with the password will ask. */
    passwordIntro?: string;
    /** What else a password needs here, below it. */
    children?: Snippet;
  } = $props();
  let toPassword = $state<HTMLElement | null>(null);
  let field = $state<HTMLElement | null>(null);
  const quiet = 'self-start px-0 underline';
</script>

{#snippet passkey()}
  <p>{m['invitation.passkey']()}</p>
  <Button type="submit" class="w-full">{passkeyLabel}</Button>
{/snippet}

{#snippet password()}
  <p>{passwordIntro}</p>
  {#if warning}<p>{warning}</p>{/if}
  <NewPassword id="password" label={m['way-in.password']()} {problem} {email} bind:ref={field} />
  {@render children?.()}
  <Button type="submit" class="w-full">{passwordLabel}</Button>
{/snippet}

{#if noPassword}
  {#if wayIn.supported}
    {@render passkey()}
  {:else if wayIn.supported === false}
    <p>{m['household-setup.unsupported']()}</p>
  {/if}
  <noscript><p>{m['household-setup.unsupported']()}</p></noscript>
  <p>{noPassword}</p>
{:else if wayIn.way === 'password'}
  {#if wayIn.supported === false}
    <p>{m['reset.first-passkey-unsupported']()}</p>
  {/if}
  <noscript><p>{m['way-in.no-script']()}</p></noscript>
  {@render password()}
  {#if wayIn.supported}
    <Button
      type="button"
      variant="link"
      class={quiet}
      onclick={() => wayIn.choose('passkey', () => toPassword)}
    >
      {m['way-in.passkey-instead']()}
    </Button>
  {/if}
{:else if wayIn.supported}
  {@render passkey()}
  {#if warning}<p>{warning}</p>{/if}
  <Button
    type="button"
    variant="link"
    class={quiet}
    bind:ref={toPassword}
    onclick={() => wayIn.choose('password', () => field)}
  >
    {m['way-in.password-instead']()}
  </Button>
{:else}
  <noscript>
    <p>{m['way-in.no-script']()}</p>
    {@render password()}
  </noscript>
{/if}
