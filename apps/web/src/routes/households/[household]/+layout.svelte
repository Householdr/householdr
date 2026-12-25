<script lang="ts">
  import { enhance } from '$app/forms';
  import { resolve } from '$app/paths';
  import LiveUpdates from '#lib/components/LiveUpdates.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { useLiveUpdates } from '#lib/hooks/use-live-updates.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { LayoutProps } from './$types';

  let { children, params }: LayoutProps = $props();

  const live = useLiveUpdates(() => params.household);
</script>

{@render children()}

<!-- On every page of a household, after the page itself (ADR-0010 §6, clarification). -->
<footer class="mx-auto w-full max-w-lg px-4 pb-12">
  <form method="POST" action={resolve('/security?/signOut')} data-send-anyway use:enhance>
    <Button type="submit" variant="outline">{m['security.sign-out']()}</Button>
  </form>
</footer>

{#if live.on}
  <LiveUpdates said={live.said} waiting={live.waiting} load={live.loadAnew} />
{/if}
