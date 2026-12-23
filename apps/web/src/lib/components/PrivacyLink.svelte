<script lang="ts">
  import { m } from '#lib/paraglide/messages.js';

  /** The instance's privacy policy (ADR-0012 §9), in a new tab so a form stays as it is. */
  let { href }: { href: string | null } = $props();
</script>

{#if href}
  <a
    {href}
    target="_blank"
    rel="external noopener noreferrer"
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['privacy.read']()}
  </a>
{/if}
