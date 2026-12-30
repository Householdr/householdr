<script lang="ts">
  import DoneBar from '#lib/components/DoneBar.svelte';
  import type { ShownWeek } from '#lib/hooks/use-insights.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  interface Props extends ShownWeek {
    /** Which week it is, in a list of them. Without it, it is the one the legend stands with. */
    name?: string;
  }
  /** How much a week planned and how much of it is done, in words and as a bar (ADR-0052 §1). */
  let { name, planned, done }: Props = $props();
</script>

<div class="flex flex-col gap-1 text-sm">
  {#if name}
    <!-- The week beside what was planned where both fit, as the list can be 12 weeks long. -->
    <div class="flex flex-wrap items-baseline justify-between gap-x-4">
      <span class="text-base">{name}</span>
      <span class="ms-auto text-end">{m['insights.planned']()} {@render time(planned.time)}</span>
    </div>
    <div class="text-end">{m['insights.done']()} {@render time(done.time)}</div>
  {:else}
    <div class="flex flex-wrap justify-between gap-x-4 text-base">
      <span>{m['insights.planned']()}</span>
      {@render time(planned.time)}
    </div>
    <div class="flex flex-wrap justify-between gap-x-4 text-base">
      <span>{m['insights.done']()}</span>
      {@render time(done.time)}
    </div>
  {/if}
  {#if planned.minutes > 0}
    <div class={name ? 'py-1' : 'py-2'}>
      <DoneBar planned={planned.minutes} done={done.minutes} />
    </div>
    {#if !name}
      <!-- For the bars only: the words above say it all to a screen reader. -->
      <div class="flex flex-wrap gap-x-4 text-muted-foreground" aria-hidden="true">
        {@render legend(m['insights.done'](), 'fill-ring forced-colors:fill-[CanvasText]')}
        {@render legend(
          m['insights.not-done'](),
          'fill-border contrast-more:fill-card contrast-more:stroke-input forced-colors:fill-[Canvas] forced-colors:stroke-[CanvasText]',
        )}
      </div>
    {/if}
  {/if}
</div>

{#snippet time(text: string)}
  <span class="font-semibold tabular-nums">{text}</span>
{/snippet}

{#snippet legend(text: string, colour: string)}
  <span class="flex items-center gap-2">
    <svg viewBox="0 0 10 10" class="size-2.5 shrink-0">
      <circle cx="5" cy="5" r="4.5" class={colour} />
    </svg>
    {text}
  </span>
{/snippet}
