<script lang="ts">
  import { m } from '#lib/paraglide/messages.js';

  /**
   * The instance's accessibility statement (ADR-0011 §9), in a new tab so a form stays as it is.
   * `quiet` is for the bottom of the pages before signing in, apart from the ways to sign in.
   */
  let { href, quiet = false }: { href: string | null; quiet?: boolean } = $props();
</script>

{#if href}
  <a
    {href}
    target="_blank"
    rel="external noopener noreferrer"
    class={[
      'flex min-h-11 items-center self-start underline underline-offset-4',
      quiet && 'text-sm text-muted-foreground',
    ]}
  >
    {m['accessibility.read']()}
  </a>
{/if}
