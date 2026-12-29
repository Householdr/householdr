<script lang="ts">
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { afterSignIn } from '#lib/after-sign-in.js';
  import Row from '#lib/components/Row.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { usePasskeys } from '#lib/hooks/use-passkeys.svelte.js';
  import shieldCheck from '#lib/icons/shield-check.js';
  import usersThree from '#lib/icons/users-three.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  const passkeys = usePasskeys();
</script>

<svelte:head>
  <title>{m['signed-in.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['signed-in.title']()}</h1>
  <p class="wrap-anywhere">{m['signed-in.account']({ email: data.account })}</p>
  <Button href={afterSignIn(page.url)} class="w-full">{m['signed-in.continue']()}</Button>

  {#if data.mayChangeChild}
    <!-- For another child: signing out would take a guardian's approval again (ADR-0010 §7). -->
    <ul class="rows">
      <Row href={resolve('/change-child')} text={m['change-child.title']()} icon={usersThree} />
      <Row href={resolve('/security')} text={m['security.title']()} icon={shieldCheck} />
    </ul>
  {:else}
    <section aria-labelledby="not-you" class="flex flex-col gap-4">
      <h2 id="not-you" class="text-lg font-semibold">{m['signed-in.not-you']()}</h2>
      <p>{m['signed-in.not-you-intro']()}</p>
      <form method="POST" action={resolve('/security?/signOut')} data-send-anyway use:enhance>
        <Button type="submit" variant="outline" class="w-full">{m['security.sign-out']()}</Button>
      </form>
    </section>
  {/if}

  <!-- So the next sign-in here needs no second device (ADR-0010 §4), where the browser can. -->
  {#if data.flags.passkeys && passkeys.supported && !data.shares}
    <section aria-labelledby="passkey" class="flex flex-col gap-4">
      <h2 id="passkey" class="text-lg font-semibold">{m['signed-in.passkey']()}</h2>
      <p>{m['signed-in.passkey-intro']()}</p>
      <a
        href={resolve('/security#passkeys')}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['signed-in.passkey-add']()}
      </a>
    </section>
  {/if}
</main>
