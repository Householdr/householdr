<script lang="ts">
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import type { Attachment } from 'svelte/attachments';
  import { Button } from '#lib/components/ui/button/index.js';
  import { m } from '#lib/paraglide/messages.js';

  // What a visitor sees instead of a page, by its status alone: nothing of the error itself
  // (ADR-0017 §3). `src/error.html` says the same where SvelteKit can't draw a page.
  const notFound = $derived(page.status === 403 || page.status === 404);
  const focus: Attachment<HTMLElement> = (heading) => {
    heading.focus();
  };
</script>

<svelte:head>
  <title>{notFound ? m['error.not-found-page-title']() : m['error.failed-page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <!-- The heading takes the focus, as `ErrorSummary` does, so a screen reader reads it out: after a
       form that failed, this page comes without a navigation. -->
  <!-- svelte-ignore a11y_autofocus -->
  <h1 tabindex="-1" autofocus {@attach focus} class="text-2xl font-semibold">
    {notFound ? m['error.not-found-title']() : m['error.failed-title']()}
  </h1>
  <p>{notFound ? m['error.not-found']() : m['error.failed']()}</p>
  <Button href={resolve('/')} class="self-start">{m['error.start']()}</Button>
</main>
