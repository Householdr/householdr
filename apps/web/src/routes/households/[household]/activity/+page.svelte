<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import PastDay from '#lib/components/PastDay.svelte';
  import { useActivity } from '#lib/hooks/use-activity.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, params }: PageProps = $props();
  const activity = useActivity(() => data);
</script>

<svelte:head>
  <title>{m['activity.page-title']()}</title>
</svelte:head>

<main class="page">
  <PageHeader
    id="activity"
    title={m['activity.title']()}
    trail={[sectionLink('household', params.household)]}
    intro={data.alone ? m['activity.intro-alone']() : m['activity.intro']()}
  />

  <Card>
    {#if activity.entries.length > 0}
      <ul aria-labelledby="activity" class="rows">
        {#each activity.entries as entry (entry.id)}
          <li class="flex flex-col gap-1 p-4">
            <span class="wrap-break-word">{entry.said}</span>
            {#if entry.detail}
              <span class="wrap-break-word">{entry.detail}</span>
            {/if}
            <!-- The day only, never the time: when someone is active isn't shared (ADR-0018 §3). -->
            <span class="text-sm text-muted-foreground"><PastDay {...entry.day} /></span>
          </li>
        {/each}
      </ul>
    {:else}
      <p>{m['activity.none']()}</p>
    {/if}
  </Card>
</main>
