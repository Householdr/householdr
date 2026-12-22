<script lang="ts">
  import { enhance } from '$app/forms';
  import { Button } from '#lib/components/ui/button/index.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['change-email.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['change-email.title']()}</h1>

  <div role="status" class="flex flex-col gap-4 wrap-break-word">
    {#if form?.changed}
      <p>{m['change-email.done']({ email: form.changed })}</p>
    {:else if form?.error === 'taken'}
      <p>{m['change-email.taken']()}</p>
    {:else if form?.error === 'expired' || !data.address}
      <p>{m['change-email.expired']()}</p>
    {/if}
  </div>

  {#if form?.changed || form?.error || !data.address}
    <a href="/" class="flex min-h-11 items-center self-start underline underline-offset-4">
      {m['change-email.continue']()}
    </a>
  {:else}
    <p class="wrap-break-word">{m['change-email.intro']({ email: data.address })}</p>
    <form method="POST" use:enhance>
      <Button type="submit">{m['change-email.confirm']()}</Button>
    </form>
  {/if}
</main>
