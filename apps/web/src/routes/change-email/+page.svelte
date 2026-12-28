<script lang="ts">
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();

  /** What became of the link: changed, or why not; nothing while it can still be used. */
  const outcome = $derived.by(() => {
    if (form?.changed) return 'changed';
    if (form?.error) return form.error;
    if (data.otherAccount) return 'other-account';
    return data.address ? undefined : 'expired';
  });

  /** The outcome in words (CODE-13). */
  const status = $derived.by(() => {
    switch (outcome) {
      case 'changed':
        return m['change-email.done']({ email: form?.changed ?? '' });
      case 'taken':
        return m['change-email.taken']();
      case 'other-account':
        return m['change-email.other-account']();
      case 'expired':
        return m['change-email.expired']();
      default:
        return '';
    }
  });
</script>

<svelte:head>
  <title>{m['change-email.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">
    {m['change-email.title']()}
  </h1>

  <!-- Takes no room while empty, but stays in place to be announced (UI-12). -->
  <p role="status" class="wrap-break-word empty:-mb-6">{status}</p>

  {#if outcome === 'expired' || outcome === 'taken'}
    <!-- The address stays as it was: where to ask for a new link, or choose another address. -->
    <a
      href={resolve('/security#email')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['change-email.settings']()}
    </a>
  {:else if outcome}
    <a
      href={resolve('/')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['change-email.continue']()}
    </a>
  {:else}
    <p class="wrap-break-word">{m['change-email.intro']({ email: data.address ?? '' })}</p>
    <form method="POST" use:enhance>
      <Button type="submit">{m['change-email.confirm']()}</Button>
    </form>
  {/if}
</main>
