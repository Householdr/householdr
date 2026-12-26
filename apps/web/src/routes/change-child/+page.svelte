<script lang="ts">
  import { resolve } from '$app/paths';
  import ChildrenHere from '#lib/components/ChildrenHere.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['change-child.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['change-child.title']()}</h1>
  {#if form?.gone}
    <ErrorSummary heading={m['sign-in.failed']()} message={m['change-child.gone']()} />
  {/if}
  <p class="wrap-anywhere">{m['change-child.now']({ name: data.using.name })}</p>
  {#if data.resting.length > 0}
    <ChildrenHere resting={data.resting} />
  {:else}
    <p>{m['change-child.nobody']()}</p>
  {/if}
  <!-- A guardian puts another child on the device, without anyone signing out (ADR-0010 §7). -->
  <a
    href={resolve('/sign-in/device?child')}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['change-child.add']()}
  </a>
  <a
    href={resolve('/sign-in')}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['change-child.other']()}
  </a>
  <a href={resolve('/')} class="flex min-h-11 items-center self-start underline underline-offset-4">
    {m['home.title']()}
  </a>
</main>
