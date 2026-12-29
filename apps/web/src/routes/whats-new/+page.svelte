<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { dayText } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import { trailStart } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['whats-new.page-title']()}</title>
</svelte:head>

<main class="page">
  <PageHeader title={m['whats-new.title']()} trail={[trailStart(data.trailFrom)]} />

  <Card>
    {#each data.entries as entry (entry.number)}
      <article class="flex flex-col gap-2 wrap-break-word">
        <h2 class="text-lg font-semibold">{entry.title}</h2>
        <p class="text-sm text-muted-foreground">
          <time datetime={entry.date}>{dayText(entry.date, data.locale)}</time>
        </p>
        <p>{entry.text}</p>
      </article>
    {/each}
  </Card>
</main>
