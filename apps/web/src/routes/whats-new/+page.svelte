<script lang="ts">
  import { resolve } from '$app/paths';
  import { dayText } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['whats-new.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['whats-new.title']()}</h1>

  {#each data.entries as entry (entry.number)}
    <article class="flex flex-col gap-2 wrap-break-word">
      <h2 class="text-lg font-semibold">{entry.title}</h2>
      <p class="text-sm text-muted-foreground">
        <time datetime={entry.date}>{dayText(entry.date, data.locale)}</time>
      </p>
      <p>{entry.text}</p>
    </article>
  {/each}

  <a href={resolve('/')} class="flex min-h-11 items-center self-start underline underline-offset-4">
    {m['notification-settings.back']()}
  </a>
</main>
