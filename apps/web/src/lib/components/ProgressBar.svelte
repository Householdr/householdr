<script lang="ts">
  /**
   * How far something is, from 0 to 1, beside words that say it, so hidden from screen readers (UI-15).
   * An SVG, as an inline style isn't allowed (ADR-0049 §5).
   */
  let { part }: { part: number } = $props();
</script>

<span
  aria-hidden="true"
  class="block h-2 w-full overflow-hidden rounded-full border border-input bg-muted"
>
  <svg viewBox="0 0 1 1" preserveAspectRatio="none" class="block size-full text-secondary">
    <rect width={part} height="1" fill="currentColor" class="forced-colors:fill-[Highlight]" />
  </svg>
</span>
