<script lang="ts">
  import '../app.css';
  import { page } from '$app/state';
  import Menu from '#lib/components/Menu.svelte';
  import NewAccessKeys from '#lib/components/NewAccessKeys.svelte';
  import OfflineForms from '#lib/components/OfflineForms.svelte';
  import SignOut from '#lib/components/SignOut.svelte';
  import TakeOverEnded from '#lib/components/TakeOverEnded.svelte';
  import TakingOver from '#lib/components/TakingOver.svelte';
  import { useHydrationMark } from '#lib/hooks/use-hydration-mark.svelte.js';
  import { useLanguage } from '#lib/hooks/use-language.svelte.js';
  import { useMenu } from '#lib/hooks/use-menu.svelte.js';
  import { useOfflineForms } from '#lib/hooks/use-offline-forms.svelte.js';
  import { usePageTransitions } from '#lib/hooks/use-page-transitions.svelte.js';
  import { m } from '../lib/paraglide/messages.js';
  import type { LayoutProps } from './$types';

  let { children, data }: LayoutProps = $props();

  usePageTransitions();
  useHydrationMark();
  useLanguage();
  const forms = useOfflineForms();
  const menu = useMenu();
  // A new access key shows only once, and the notice's button or link would take it away, so the notice
  // waits for the next page.
  const madeKey = $derived(
    Boolean((page.form as { key?: { secret?: string } } | null)?.key?.secret),
  );
</script>

<svelte:head>
  <title>{m['app.name']()}</title>
</svelte:head>

<!-- As high as the window, so that the menu is at the bottom of a short page too. -->
<div class={[menu.household && 'flex min-h-dvh flex-col']}>
  {#if menu.household}
    <Menu household={menu.household} alone={menu.alone} path={menu.path} />
  {/if}

  {#if data.becomesOwnOn}
    <TakingOver day={data.becomesOwnOn} locale={data.locale} />
  {:else if data.becomesOwnNoMore}
    <TakeOverEnded />
  {/if}

  {#if !page.error && !madeKey && data.newKeys.length > 0}
    <NewAccessKeys keys={data.newKeys} />
  {/if}

  {@render children()}

  <!-- An error page leads to the start page, which has it. -->
  {#if data.signOut && !page.error}
    <SignOut childrenStay={data.childrenStay} />
  {/if}

  <OfflineForms stopped={forms.stopped} />
</div>
