<script lang="ts">
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, params }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['first-round.hand-over-page-title']({ name: data.player })}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold wrap-break-word">
    {m['first-round.hand-over-title']({ name: data.player })}
  </h1>
  <p class="wrap-break-word">{m['first-round.hand-over']({ name: data.player })}</p>
  <Button
    href={resolve('/households/[household]/members/[member]/comparisons/play', params)}
    class="w-full"
  >
    {m['first-round.hand-over-start']()}
  </Button>
  <a
    href={resolve('/households/[household]', { household: params.household })}
    class="flex min-h-11 items-center self-start wrap-break-word underline underline-offset-4"
  >
    {m['comparisons.back']({ household: data.household })}
  </a>
</main>
