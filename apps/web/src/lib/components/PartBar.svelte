<script lang="ts">
  /**
   * How much `value` is of `full`, as a bar from the start, in the colour of what was planned
   * (`PlannedAndDone`, ADR-0052 §1). Only beside the value in words, so a screen reader skips it
   * (UI-15).
   */
  let { value, full }: { value: number; full: number } = $props();
</script>

<span class="block py-1 rtl:-scale-x-100" aria-hidden="true">
  <!-- The track is a <span>: a contrast theme leaves an <svg> its own background and border. -->
  <span class="block overflow-hidden rounded-full border border-input bg-muted">
    <svg viewBox="0 0 {full} 1" preserveAspectRatio="none" class="block h-1.5 w-full">
      <rect width={value} height="1" class="fill-input forced-colors:fill-[CanvasText]" />
    </svg>
  </span>
</span>
