<script lang="ts">
  /**
   * How much of what was `planned` is `done`, as one bar in two parts: done first, then what isn't
   * (ADR-0052 §1). Only beside both in words, so a screen reader skips it (UI-15). A small part is
   * drawn a little longer, so that it stays visible.
   */
  let { planned, done }: { planned: number; done: number } = $props();

  const least = 3;
  const part = $derived(
    done >= planned ? 100 : Math.min(100 - least, Math.max(least, (100 * done) / planned)),
  );
</script>

<!--
  The gap is the card's colour around the first part, so it follows its round end. The rest is an
  outline where more contrast is asked for.
-->
<svg class="block h-2.5 w-full overflow-hidden rounded-full rtl:-scale-x-100" aria-hidden="true">
  <rect
    width="100%"
    height="100%"
    rx="5"
    class="fill-border stroke-2 [rx:--spacing(1.25)] contrast-more:fill-card contrast-more:stroke-input forced-colors:fill-[Canvas] forced-colors:stroke-[CanvasText]"
  />
  {#if done > 0}
    <rect
      width="{part}%"
      height="100%"
      rx="5"
      class="fill-ring stroke-card stroke-6 [paint-order:stroke] [rx:--spacing(1.25)] forced-colors:fill-[CanvasText] forced-colors:stroke-[Canvas]"
    />
  {/if}
</svg>
