<script lang="ts">
  import '../app.css';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { onTheWayBack } from '#lib/after-sign-in.js';
  import KeptTasksSaid from '#lib/components/KeptTasksSaid.svelte';
  import Menu from '#lib/components/Menu.svelte';
  import NewAccessKeys from '#lib/components/NewAccessKeys.svelte';
  import OfflineForms from '#lib/components/OfflineForms.svelte';
  import TakeOverEnded from '#lib/components/TakeOverEnded.svelte';
  import TakingOver from '#lib/components/TakingOver.svelte';
  import TopBar from '#lib/components/TopBar.svelte';
  import { useHydrationMark } from '#lib/hooks/use-hydration-mark.svelte.js';
  import { useKeptTasks } from '#lib/hooks/use-kept-tasks.svelte.js';
  import { useLanguage } from '#lib/hooks/use-language.svelte.js';
  import { useLinkedSection } from '#lib/hooks/use-linked-section.svelte.js';
  import { useMenu } from '#lib/hooks/use-menu.svelte.js';
  import { useNotConnected } from '#lib/hooks/use-not-connected.svelte.js';
  import { useOfflineForms } from '#lib/hooks/use-offline-forms.svelte.js';
  import { usePageTransitions } from '#lib/hooks/use-page-transitions.svelte.js';
  import { m } from '../lib/paraglide/messages.js';
  import type { LayoutProps } from './$types';

  let { children, data }: LayoutProps = $props();

  usePageTransitions();
  useHydrationMark();
  useLanguage();
  useNotConnected();
  useLinkedSection();
  const forms = useOfflineForms();
  const kept = useKeptTasks();
  const menu = useMenu();
  // Signed out, a language is chosen on the page itself, which then comes back in it (ADR-0016 §2).
  const languageAction = $derived(
    data.languageFrom === null || page.error
      ? undefined
      : onTheWayBack(`${resolve('/language')}?from=${data.languageFrom}`, page.url),
  );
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
  <!-- An error page leads to the start page, with no more than the logo above it. -->
  <TopBar
    person={page.error ? null : data.person}
    handedOver={data.handedOver && !page.error}
    mayChangeChild={data.mayChangeChild}
    childrenStay={data.childrenStay}
    language={data.language}
    {languageAction}
    offers={{ languages: data.flags['choose-language'], walkthrough: data.flags.walkthrough }}
  />

  <!-- In a wide window the menu and the page stand in the middle together, as wide as the bar (ADR-0048
       §2). -->
  <div
    class={[
      menu.household &&
        'flex grow flex-col beside:grid beside:grid-cols-[11rem_minmax(0,48rem)] beside:justify-center beside:gap-x-4 beside:px-4',
    ]}
  >
    {#if menu.household}
      <Menu household={menu.household} alone={menu.alone} path={menu.path} />
    {/if}

    <div data-beside-menu={menu.household ? '' : undefined} class="min-w-0">
      {#if data.becomesOwn}
        <TakingOver {...data.becomesOwn} locale={data.locale} />
      {:else if data.becomesOwnNoMore}
        <TakeOverEnded />
      {/if}

      {#if !page.error && !madeKey && data.newKeys.length > 0}
        <NewAccessKeys keys={data.newKeys} />
      {/if}

      {@render children()}

      <KeptTasksSaid said={kept.said} />
      <OfflineForms stopped={forms.stopped} />
    </div>
  </div>
</div>
