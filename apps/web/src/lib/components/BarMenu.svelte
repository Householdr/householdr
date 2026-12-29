<script lang="ts">
  import type { Snippet } from 'svelte';
  import { useBarMenu } from '#lib/hooks/use-bar-menu.svelte.js';

  interface Props {
    /** What opens it. */
    opener: Snippet;
    children: Snippet;
  }
  /**
   * A menu at the end of the top bar (ADR-0048 §2). It is a `<details>`, which every browser opens and
   * closes by itself, so also without JavaScript and in the oldest one we support (ADR-0011 §2).
   */
  let { opener, children }: Props = $props();
  const menu = useBarMenu();
</script>

<details bind:open={menu.open} {@attach menu.closing} class="relative">
  <summary
    class="flex min-h-11 min-w-11 cursor-pointer list-none items-center justify-center rounded-md [&::-webkit-details-marker]:hidden"
  >
    {@render opener()}
  </summary>
  <div
    class="absolute end-0 top-full z-20 mt-1 flex max-h-[calc(100dvh-5rem)] w-72 max-w-[calc(100vw-1rem)] flex-col overflow-y-auto card p-2 wrap-anywhere shadow-lg"
  >
    {@render children()}
  </div>
</details>
