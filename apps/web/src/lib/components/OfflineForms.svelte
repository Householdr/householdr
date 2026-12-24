<script lang="ts">
  import { showStopped, type Stopped } from '#lib/hooks/use-offline-forms.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * Says that a form wasn't sent, as there is no connection, and that it stays as it is (ADR-0019
   * §7), again for each attempt. It comes after the page and, where the window has room for both,
   * stays in view at the bottom; elsewhere the page scrolls to it.
   */
  let { stopped }: { stopped: Stopped | null } = $props();
</script>

<div bind:this={bar} aria-live="polite" class="bottom-0 mx-auto w-full max-w-lg px-4 roomy:sticky">
  {#key stopped}
    {#if stopped}
      <p
        data-not-sent
        {@attach showStopped(stopped)}
        class="mb-4 rounded-lg border bg-background p-4 text-sm wrap-break-word shadow-lg"
      >
        {m['offline.not-sent']()}
      </p>
    {/if}
  {/key}
</div>
