<script lang="ts">
  import type { Snippet } from 'svelte';
  import { resolve } from '$app/paths';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * How the guardians of a child decide something together (ADR-0029, ADR-0033), above the form that
   * asks the others: while something is asked already there is none, and after an old sign-in they
   * confirm it is them first (ADR-0010 §6).
   */
  let { asked, confirm, children }: { asked: boolean; confirm: boolean; children: Snippet } =
    $props();
</script>

<p>{m['guardian-requests.how']()}</p>
{#if asked}
  <p>{m['guardian-requests.one-at-a-time']()}</p>
  <a
    href={resolve('/children')}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['children.title']()}
  </a>
{:else if confirm}
  <p>{m['remove.confirm']()}</p>
  <a
    href={resolve('/security?confirm=child-request')}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['remove.confirm-link']()}
  </a>
{:else}
  {@render children()}
{/if}
