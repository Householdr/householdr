<!--
  A past day said vaguely, such as “Last week”, with the exact day in a tooltip that opens on hover,
  on keyboard focus and on a tap (ADR-0008 §6, clarification). A day said exactly needs none.
-->
<script lang="ts">
  import { Tooltip } from 'bits-ui';
  import { onMount, tick } from 'svelte';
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

  /** Ties the button to the tooltip, which comes later. */
  const tether = Tooltip.createTether();
  let trigger = $state<HTMLElement | null>(null);
  let Content = $state.raw<typeof DayTooltip>();
  let open = $state(false);
  /** Whether the press on the trigger is a touch, which opens no tooltip by itself. */
  let touch = false;

  // Its code is large and only shows the exact day, so it loads once the page is there (UI-18).
  onMount(async () => {
    if (said === exact) return;
    try {
      Content = (await import('./DayTooltip.svelte')).default;
    } catch {
      return; // Without a connection, say: the day is still said, only less exactly.
    }
    await tick();
    // Asked for while it was on its way.
    if (trigger?.matches(':hover, :focus')) tether.open(trigger.id);
  });
</script>

{#if said === exact}
  <time {datetime}>{said}</time>
{:else}
  <!-- At least 44 × 44 px to press (UI-8), without moving the text around it. Nothing between the
       button and the tooltip: a space there would show after the day, in the middle of a sentence. -->
  <Tooltip.Trigger
    type="button"
    {tether}
    bind:ref={trigger}
    class="relative cursor-help rounded-sm underline decoration-dotted underline-offset-4 before:absolute before:top-1/2 before:left-1/2 before:h-11 before:w-[max(100%,2.75rem)] before:-translate-x-1/2 before:-translate-y-1/2 before:content-[''] focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-hidden"
    onpointerdown={(event: PointerEvent) => {
      touch = event.pointerType === 'touch';
    }}
    onclick={() => {
      if (touch && Content) open = !open;
    }}
  >
    <time {datetime}>{said}</time>
  </Tooltip.Trigger>{#if Content}<Content {tether} {exact} bind:open />{/if}
{/if}
