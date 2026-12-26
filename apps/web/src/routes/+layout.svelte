<script lang="ts">
  import '../app.css';
  import { page } from '$app/state';
  import OfflineForms from '#lib/components/OfflineForms.svelte';
  import SignOut from '#lib/components/SignOut.svelte';
  import { useHydrationMark } from '#lib/hooks/use-hydration-mark.svelte.js';
  import { useOfflineForms } from '#lib/hooks/use-offline-forms.svelte.js';
  import { usePageTransitions } from '#lib/hooks/use-page-transitions.svelte.js';
  import { m } from '../lib/paraglide/messages.js';
  import type { LayoutProps } from './$types';

  let { children, data }: LayoutProps = $props();

  usePageTransitions();
  useHydrationMark();
  const forms = useOfflineForms();
</script>

<svelte:head>
  <title>{m['app.name']()}</title>
</svelte:head>

{@render children()}

<!-- An error page leads to the start page, which has it. -->
{#if data.signOut && !page.error}
  <SignOut childrenStay={data.childrenStay} />
{/if}

<OfflineForms stopped={forms.stopped} />
