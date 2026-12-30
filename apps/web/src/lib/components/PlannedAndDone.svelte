<script lang="ts">
  import type { ShownWeek } from '#lib/hooks/use-insights.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * How much a week planned and how much of it is done, as one bar with two lines on the same scale
   * (ADR-0052 §1). The words beside each line say the same, so a screen reader skips the bar (UI-15).
   */
  let { planned, done, full }: ShownWeek = $props();
</script>

<span class="flex flex-col gap-1 text-sm text-card-foreground">
  {@render words(m['insights.planned'](), planned.time)}
  <span class="block rtl:-scale-x-100" aria-hidden="true">
    <!-- The track is a <span>: a contrast theme leaves an <svg> its own background and border. -->
    <span
      class="flex flex-col gap-0.5 overflow-hidden rounded-md border border-input bg-muted p-0.5"
    >
      {@render line(planned.minutes, 'fill-input')}
      {@render line(done.minutes, 'fill-ring')}
    </span>
  </span>
  {@render words(m['insights.done'](), done.time)}
</span>

{#snippet words(name: string, time: string)}
  <span class="flex flex-wrap justify-between gap-x-4">
    <span>{name}</span>
    <span class="font-semibold tabular-nums">{time}</span>
  </span>
{/snippet}

{#snippet line(minutes: number, colour: string)}
  <svg viewBox="0 0 {full} 1" preserveAspectRatio="none" class="block h-2 w-full">
    <rect width={minutes} height="1" class={[colour, 'forced-colors:fill-[CanvasText]']} />
  </svg>
{/snippet}
