<script lang="ts">
  import type { Snippet } from 'svelte';
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * How the guardians of a child's account decide something together (ADR-0033), above the form that
   * asks the others: while something is asked already there is none, and after an old sign-in they
   * confirm it is them first (ADR-0010 §6). `later` is that they asked too often today.
   */
  let {
    asked,
    confirm,
    later = false,
    children,
  }: {
    asked: boolean;
    confirm: boolean;
    later?: boolean | undefined;
    children: Snippet;
  } = $props();
</script>

{#if later}
  <ErrorSummary
    heading={m['guardian-requests.not-asked']()}
    message={m['guardian-requests.later']()}
  />
{/if}
<p>{m['guardian-requests.how']()}</p>
{#if asked}
  <p>{m['guardian-requests.one-at-a-time']()}</p>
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
