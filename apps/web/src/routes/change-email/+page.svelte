<script lang="ts">
  import { enhance, type SubmitFunction } from '$app/forms';
  import { tick } from 'svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();

  let heading: HTMLHeadingElement | undefined = $state();

  /** What became of the link, in words; empty while it can still be used. */
  const status = $derived.by(() => {
    if (form?.changed) return m['change-email.done']({ email: form.changed });
    if (form?.error === 'taken') return m['change-email.taken']();
    if (form?.error === 'other-account' || data.otherAccount) {
      return m['change-email.other-account']();
    }
    if (form?.error === 'expired' || !data.address) return m['change-email.expired']();
    return '';
  });

  // The button leaves once it is pressed, so the focus goes to the heading above the outcome
  // rather than to the top of the page (UI-7).
  const keepFocus: SubmitFunction =
    () =>
    async ({ update }) => {
      await update();
      await tick();
      heading?.focus();
    };
</script>

<svelte:head>
  <title>{m['change-email.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  <h1 tabindex="-1" bind:this={heading} class="text-2xl font-semibold">
    {m['change-email.title']()}
  </h1>

  <!-- Takes no room while empty, but stays in place to be announced (UI-12). -->
  <p role="status" class="wrap-break-word empty:-mb-6">{status}</p>

  {#if status}
    <a href="/" class="flex min-h-11 items-center self-start underline underline-offset-4">
      {m['change-email.continue']()}
    </a>
  {:else}
    <p class="wrap-break-word">{m['change-email.intro']({ email: data.address ?? '' })}</p>
    <form method="POST" use:enhance={keepFocus}>
      <Button type="submit">{m['change-email.confirm']()}</Button>
    </form>
  {/if}
</main>
