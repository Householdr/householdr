<script lang="ts">
  import type { ShownWeek } from '#lib/hooks/use-insights.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  interface Props extends ShownWeek {
    /** Which week it is, in a list of them. */
    name?: string;
  }
  /**
   * How much a week planned and how much of it is done, as one bar with two lines on the same scale
   * (ADR-0052 §1). The words beside each line say the same, so a screen reader skips the bar (UI-15).
   * What was planned is the thinner line, so they differ without colour too (UI-9).
   */
  let { name, planned, done, full }: Props = $props();
</script>

<div class="flex flex-col gap-1 text-sm">
  {#if name}
    <!-- Both on one line where they fit, as the list can be 12 weeks long. -->
    <div class="flex flex-wrap items-baseline justify-between gap-x-4">
      <span class="text-base">{name}</span>
      <span class="ms-auto">{m['insights.planned']()} {@render time(planned.time)}</span>
    </div>
  {:else}
    <div class="flex flex-wrap justify-between gap-x-4">
      {m['insights.planned']()}
      {@render time(planned.time)}
    </div>
  {/if}
  <!-- The track is no <svg>: a contrast theme leaves one its own background and border. -->
  <div
    class="flex flex-col gap-0.5 overflow-hidden rounded-md border border-input bg-muted p-0.5 rtl:-scale-x-100"
    aria-hidden="true"
  >
    {@render line(planned.minutes, 'h-1', 'fill-input')}
    {@render line(done.minutes, 'h-2.5', 'fill-ring')}
  </div>
  <div class={['flex flex-wrap', name ? 'justify-end gap-x-1' : 'justify-between gap-x-4']}>
    {m['insights.done']()}
    {@render time(done.time)}
  </div>
</div>

{#snippet time(text: string)}
  <span class="font-semibold tabular-nums">{text}</span>
{/snippet}

{#snippet line(minutes: number, height: string, colour: string)}
  <svg viewBox="0 0 {full} 1" preserveAspectRatio="none" class={['block w-full shrink-0', height]}>
    <rect width={minutes} height="1" class={[colour, 'forced-colors:fill-[CanvasText]']} />
  </svg>
{/snippet}
