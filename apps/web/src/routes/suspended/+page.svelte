<script lang="ts">
  import { resolve } from '$app/paths';
  import ReportContact from '#lib/components/ReportContact.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['suspended.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['suspended.title']()}</h1>
  <p>{m['suspended.intro']()}</p>
  <ReportContact contact={data.contact} />
  <Button href={resolve('/sign-in')} class="w-full">{m['suspended.sign-in']()}</Button>
</main>
