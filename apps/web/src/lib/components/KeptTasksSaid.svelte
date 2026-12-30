<script lang="ts">
  import { showSaid } from '#lib/hooks/use-offline-forms.svelte.js';

  /**
   * What became of tasks ticked without a connection, once they were sent (ADR-0050 §5). It comes after
   * the page and, where the window has room for both, stays in view at the bottom; elsewhere the page
   * scrolls to it.
   */
  let { said }: { said: string[] } = $props();
</script>

<div aria-live="polite" class="bottom-(--menu-height) mx-auto w-full max-w-lg px-4 roomy:sticky">
  {#key said}
    {#if said.length > 0}
      <div
        data-not-sent
        {@attach showSaid}
        class="mb-4 flex flex-col gap-2 rounded-lg border bg-card p-4 text-sm shadow-lg"
      >
        {#each said as line (line)}<p class="wrap-break-word">{line}</p>{/each}
      </div>
    {/if}
  {/key}
</div>
