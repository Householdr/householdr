<script lang="ts">
  import '../app.css';
  import type { Snippet } from 'svelte';
  import OfflineForms from '#lib/components/OfflineForms.svelte';
  import { useHydrationMark } from '#lib/hooks/use-hydration-mark.svelte.js';
  import { useOfflineForms } from '#lib/hooks/use-offline-forms.svelte.js';
  import { usePageTransitions } from '#lib/hooks/use-page-transitions.svelte.js';
  import { m } from '../lib/paraglide/messages.js';

  let { children }: { children: Snippet } = $props();

  usePageTransitions();
  useHydrationMark();
  const forms = useOfflineForms();
</script>

<svelte:head>
  <title>{m['app.name']()}</title>
</svelte:head>

{@render children()}

<OfflineForms stopped={forms.stopped} />
