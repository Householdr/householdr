<script lang="ts">
  /**
   * How much time was planned, `value` of `full`, as a bar from the start to compare with those
   * beside it, in a colour that says neither done nor not done (`DoneBar`, ADR-0052 §1). Only beside
   * the value in words, so a screen reader skips it (UI-15).
   */
  let { value, full }: { value: number; full: number } = $props();
</script>

<svg class="my-1 block h-2.5 w-full rtl:-scale-x-100" aria-hidden="true">
  <rect
    width="{(100 * value) / full}%"
    height="100%"
    rx="5"
    class="fill-planned [rx:--spacing(1.25)] forced-colors:fill-[CanvasText]"
  />
</svg>
