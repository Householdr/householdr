<script lang="ts">
  import type { Snippet } from 'svelte';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { confirmFirst } from '#lib/after-sign-in.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * How the guardians of a child decide something together (ADR-0029, ADR-0033), above the form that
   * asks the others: while something is asked already there is none, and after an old sign-in they
   * confirm it is them first (ADR-0010 §6). It links to what is asked, unless the page does already.
   */
  let {
    asked,
    confirm,
    linked = false,
    children,
  }: { asked: boolean; confirm: boolean; linked?: boolean; children: Snippet } = $props();
</script>

<p>{m['guardian-requests.how']()}</p>
{#if asked}
  <p>{m['guardian-requests.one-at-a-time']()}</p>
  {#if !linked}
    <a
      href={resolve('/children')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['children.title']()}
    </a>
  {/if}
{:else if confirm}
  <p>{m['remove.confirm']()}</p>
  <a
    href={resolve(confirmFirst('child-request', page.url.pathname))}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['remove.confirm-link']()}
  </a>
{:else}
  {@render children()}
{/if}
