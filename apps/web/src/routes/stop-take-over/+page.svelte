<script lang="ts">
  import { resolve } from '$app/paths';
  import ReportContact from '#lib/components/ReportContact.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['stop-take-over.page-title']()}</title>
</svelte:head>

<!-- What the button does, before anything changes (ADR-0043 §2). -->
<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['stop-take-over.title']()}</h1>
  {#if form?.done}
    <p role="status">{m['stop-take-over.done']()}</p>
  {:else if form?.gone || !data.works}
    <p role="status">{m['stop-take-over.gone']()}</p>
  {:else}
    <p>{m['stop-take-over.intro']()}</p>
    <form method="POST" use:enhance>
      <Button type="submit" class="w-full">{m['take-over.stop']()}</Button>
    </form>
  {/if}
  <p>{m['take-over.worried']()}</p>
  <ReportContact contact={data.contact} />
  <a href={resolve('/')} class="flex min-h-11 items-center self-start underline underline-offset-4">
    {m['change-email.continue']()}
  </a>
</main>
