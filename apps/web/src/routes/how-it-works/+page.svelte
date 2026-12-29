<script lang="ts">
  import { resolve } from '$app/paths';
  import PrivacyLink from '#lib/components/PrivacyLink.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { useLinkedSection } from '#lib/hooks/use-linked-section.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  useLinkedSection();

  /** The five points of ADR-0007 §5; a child reads the same story in simpler words. */
  const points = $derived(
    data.child
      ? {
          plan: [m['how-it-works.child-plan']()],
          points: [m['how-it-works.child-points']()],
          comparisons: [m['how-it-works.child-comparisons']()],
          privacy: [
            m['how-it-works.child-privacy'](),
            ...(data.homes > 1 ? [m['how-it-works.child-homes']()] : []),
            ...(data.managed ? [m['how-it-works.child-managed']()] : []),
          ],
          install: [m['how-it-works.child-install']()],
        }
      : {
          plan: [m['how-it-works.plan']()],
          points: [m['how-it-works.points']()],
          comparisons: [m['how-it-works.comparisons']()],
          privacy: [
            m['how-it-works.privacy-kept'](),
            m['how-it-works.privacy-seen'](),
            m['how-it-works.privacy-yours'](),
            m['how-it-works.privacy-server'](),
          ],
          install: [m['how-it-works.install']()],
        },
  );
</script>

<svelte:head>
  <title>{m['how-it-works.page-title']()}</title>
</svelte:head>

<!-- Its own marker shows it opens, and the padding makes it 44 px high (UI-8). The id is inside, so
     that a link to it opens the section; and on paper every section is open (`data-list`). -->
{#snippet point(id: string, title: string, paragraphs: string[], open = false)}
  <details {open} data-list>
    <summary class="min-h-11 cursor-pointer py-2.5 wrap-break-word">
      <h2 class="inline text-lg font-semibold">{title}</h2>
    </summary>
    <div {id} class="flex scroll-mt-16 flex-col gap-4 pb-4">
      {#each paragraphs as paragraph (paragraph)}
        <p>{paragraph}</p>
      {/each}
    </div>
  </details>
{/snippet}

<main class="mx-auto flex w-full max-w-lg flex-col gap-4 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['how-it-works.title']()}</h1>
  <!-- Skips it: on to their household, for a head in setup where that resumes (ADR-0007 §2). -->
  <a
    href={resolve('/')}
    data-sveltekit-reload
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['how-it-works.continue']()}
  </a>

  <div class="divide-y border-y">
    {@render point('plan', m['how-it-works.plan-title'](), points.plan, true)}
    {@render point('points', m['how-it-works.points-title'](), points.points)}
    {@render point('comparisons', m['comparisons.title'](), points.comparisons)}
    {@render point('privacy', m['how-it-works.privacy-title'](), points.privacy)}
    <!-- Installing it is for push, which not every instance offers (ADR-0014 §7, clarification). -->
    {#if data.push}
      {@render point('install', m['how-it-works.install-title'](), points.install)}
    {/if}
  </div>
  <!-- Never folded away (ADR-0012 §9). -->
  <PrivacyLink href={data.privacy} />

  <Button href={resolve('/')} data-sveltekit-reload class="mt-2 w-full">
    {m['how-it-works.continue']()}
  </Button>
</main>
