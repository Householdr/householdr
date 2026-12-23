<script lang="ts">
  import LiveUpdates from '#lib/components/LiveUpdates.svelte';
  import { useLiveUpdates } from '#lib/hooks/use-live-updates.svelte.js';
  import type { LayoutProps } from './$types';

  let { children, params }: LayoutProps = $props();

  const live = useLiveUpdates(() => params.household);
</script>

{@render children()}

{#if live.on}
  <LiveUpdates said={live.said} waiting={live.waiting} load={live.loadAgain} />
{/if}
