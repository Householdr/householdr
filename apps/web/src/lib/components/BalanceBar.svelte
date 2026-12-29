<script lang="ts">
  import { filledBar, halfBar } from '#lib/balance-scale.js';

  /**
   * How far a member's `balance` is ahead or behind, as a bar from the middle, where `full` points
   * fill one side (ADR-0049 §5). One colour for everyone, whichever way it goes (PRIN-11). Only
   * beside the number and "ahead" or "behind" in words, so a screen reader skips it (UI-15).
   */
  let { balance, full }: { balance: number; full: number } = $props();

  const filled = $derived(filledBar(balance, full));
</script>

<span class="relative block py-1 rtl:-scale-x-100" aria-hidden="true">
  <!-- The track is a <span>: a contrast theme leaves an <svg> its own background and border. -->
  <span class="block overflow-hidden rounded-full border border-input bg-muted">
    <svg viewBox="0 0 {2 * halfBar} 1" preserveAspectRatio="none" class="block h-1.5 w-full">
      <rect {...filled} height="1" class="fill-ring forced-colors:fill-[CanvasText]" />
    </svg>
  </span>
  <!-- The middle, which is the fair portion: a border, which a contrast theme draws too. -->
  <span class="absolute inset-0 mx-auto w-0 border-s-2 border-foreground"></span>
</span>
