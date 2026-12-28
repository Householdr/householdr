<script lang="ts">
  import { m } from '#lib/paraglide/messages.js';

  /** The instance's accessibility statement (ADR-0011 §9), in a new tab so a form stays as it is. */
  let { href }: { href: string | null } = $props();
</script>

{#if href}
  <a
    {href}
    target="_blank"
    rel="external noopener noreferrer"
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['accessibility.read']()}
  </a>
{/if}
