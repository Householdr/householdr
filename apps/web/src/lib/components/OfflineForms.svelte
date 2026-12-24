<script lang="ts">
  import { m } from '#lib/paraglide/messages.js';

  /**
   * Says that a form wasn't sent, as there is no connection, and that it stays as it is (ADR-0019
   * §7). It comes after the page and, where the window has room for both, stays in view at the
   * bottom, so nothing moves; elsewhere the page scrolls to it.
   */
  let { stopped }: { stopped: boolean } = $props();
</script>

<div aria-live="assertive" class="bottom-0 mx-auto w-full max-w-lg px-4 roomy:sticky">
  {#if stopped}
    <p
      data-not-sent
      {@attach (said: HTMLElement) => {
        said.scrollIntoView({ block: 'nearest' });
      }}
      class="mb-4 rounded-lg border bg-background p-4 text-sm wrap-break-word shadow-lg"
    >
      {m['offline.not-sent']()}
    </p>
  {/if}
</div>
