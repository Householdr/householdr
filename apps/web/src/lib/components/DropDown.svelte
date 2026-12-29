<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { ClassValue } from 'svelte/elements';
  import { useDropDown } from '#lib/hooks/use-drop-down.svelte.js';

  interface Props {
    /** What opens it. */
    opener: Snippet;
    /** How that looks. */
    class?: ClassValue;
    children: Snippet;
  }
  /**
   * A list that hangs from the nearest `relative` element around it, just past its end: the bar's then
   * covers a page's Add whole, and leaves no strip of it to press. It is a `<details>`,
   * which every browser opens and closes by itself, so also without JavaScript and in the oldest one we
   * support (ADR-0011 §2, ADR-0049 §10).
   */
  let { opener, class: className, children }: Props = $props();
  const closing = useDropDown();
</script>

<details {@attach closing}>
  <summary class={['cursor-pointer list-none [&::-webkit-details-marker]:hidden', className]}>
    {@render opener()}
  </summary>
  <div
    class="absolute -end-1 top-full z-20 mt-1 flex max-h-[calc(100dvh-5rem)] w-72 max-w-[calc(100vw-1rem)] flex-col overflow-y-auto card p-2 wrap-anywhere shadow-lg"
  >
    {@render children()}
  </div>
</details>
