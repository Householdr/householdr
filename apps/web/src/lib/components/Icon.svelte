<script lang="ts">
  /**
   * An icon beside words that say the same, so hidden from screen readers (UI-4). `path` is one of
   * `lib/icons`, each imported by itself, so a page loads no more than its own (UI-18).
   */
  let { path, class: className = 'size-5' }: { path: string; class?: string } = $props();
</script>

<svg
  aria-hidden="true"
  viewBox="0 0 256 256"
  fill="currentColor"
  class={['pointer-events-none shrink-0', className]}
>
  <path d={path} />
</svg>
