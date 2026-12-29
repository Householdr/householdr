<script lang="ts">
  import { resolve } from '$app/paths';
  import Card from '#lib/components/Card.svelte';
  import OpeningRow from '#lib/components/OpeningRow.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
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

{#snippet point(id: string, title: string, paragraphs: string[], open = false)}
  <OpeningRow {id} text={title} heading {open}>
    {#each paragraphs as paragraph (paragraph)}
      <p>{paragraph}</p>
    {/each}
  </OpeningRow>
{/snippet}

<main class="page">
  <PageHeader title={m['how-it-works.title']()} />
  <!-- Skips it: on to their household, for a head in setup where that resumes (ADR-0007 §2). -->
  <a
    href={resolve('/')}
    data-sveltekit-reload
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['how-it-works.continue']()}
  </a>

  <Card>
    <ul class="rows">
      {@render point('plan', m['how-it-works.plan-title'](), points.plan, true)}
      {@render point('points', m['how-it-works.points-title'](), points.points)}
      {@render point('comparisons', m['comparisons.title'](), points.comparisons)}
      {@render point('privacy', m['how-it-works.privacy-title'](), points.privacy)}
      <!-- Installing it is for push, which not every instance offers (ADR-0014 §7, clarification). -->
      {#if data.push}
        {@render point('install', m['how-it-works.install-title'](), points.install)}
      {/if}
    </ul>
  </Card>
  <!-- Never folded away (ADR-0012 §9). -->
  <PrivacyLink href={data.privacy} />

  <Button href={resolve('/')} data-sveltekit-reload class="wide-on-phone">
    {m['how-it-works.continue']()}
  </Button>
</main>
