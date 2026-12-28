<!--
  A past day said vaguely, such as “Last week”, with the exact day in a tooltip that opens on hover,
  on keyboard focus and on a tap (ADR-0008 §6, clarification). A day said exactly needs none.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import type DayTooltip from './DayTooltip.svelte';

  interface Props {
    /** The day in words, vague or exact. */
    said: string;
    /** The exact day, such as “Monday 5 October 2026”. */
    exact: string;
    /** The day as `YYYY-MM-DD`. */
    datetime: string;
  }

  let { said, exact, datetime }: Props = $props();

  let button = $state<HTMLElement>();
  let Exact = $state.raw<typeof DayTooltip>();
  /** Whether the button had the focus when the one with the tooltip took its place. */
  let focused = $state(false);

  // The code of a tooltip is large and only shows the exact day, so it loads once the page is there,
  // with the button it needs for it (UI-18).
  onMount(async () => {
    if (said === exact) return;
    try {
      const { default: loaded } = await import('./DayTooltip.svelte');
      focused = button?.matches(':focus') === true;
      Exact = loaded;
    } catch {
      // Without a connection, say: the day is still said, only less exactly.
    }
  });

  // At least 44 × 44 px to press (UI-8), without moving the text around it.
  const look =
    "relative cursor-help rounded-sm underline decoration-dotted underline-offset-4 before:absolute before:top-1/2 before:left-1/2 before:h-11 before:w-[max(100%,2.75rem)] before:-translate-x-1/2 before:-translate-y-1/2 before:content-[''] focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-hidden";
</script>

{#if said === exact}
  <time {datetime}>{said}</time>
{:else if Exact}
  <Exact {said} {exact} {datetime} {focused} class={look} />
{:else}
  <button bind:this={button} type="button" class={look}><time {datetime}>{said}</time></button>
{/if}
