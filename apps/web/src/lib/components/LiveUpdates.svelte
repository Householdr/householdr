<script lang="ts">
  import { Button } from '#lib/components/ui/button/index.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * What a page that follows changes tells its reader (ADR-0019 §4): what others changed, for
   * whoever hears the page, as everyone else sees it in place; and, while the page is in use, that it
   * may have changed, with a way to load it that they choose. That bar comes after the page and,
   * where the window has room for both, stays in view at the bottom, so nothing else moves.
   */
  let { said, waiting, load }: { said: string; waiting: boolean; load: () => void } = $props();
</script>

<p aria-live="polite" class="sr-only">{waiting ? m['live.waiting']() : said}</p>

{#if waiting}
  <div
    data-live-waiting
    class="bottom-(--menu-height) mx-auto w-full max-w-lg px-4 pb-4 roomy:sticky"
  >
    <div
      class="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background p-4 shadow-lg"
    >
      <p class="min-w-0 flex-1 basis-48 text-sm wrap-break-word">{m['live.waiting']()}</p>
      <Button type="button" variant="outline" onclick={load}>{m['live.load']()}</Button>
    </div>
  </div>
{/if}
