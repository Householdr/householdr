<script lang="ts">
  import { resolve } from '$app/paths';
  import ReportContact from '#lib/components/ReportContact.svelte';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['paused.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['paused.title']()}</h1>
  <p>{m['paused.intro']()}</p>
  <ReportContact contact={data.contact} />
  <a
    href={resolve('/account')}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['paused.account']()}
  </a>
</main>
