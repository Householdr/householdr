<script lang="ts">
  import type { ResolvedPathname } from '$app/types';

  /**
   * Another way on from a page before signing in: small, so it doesn't compete with the page's button
   * (ADR-0048), and still 44 px high (ADR-0011 §1).
   */
  let { href, text }: { href: ResolvedPathname; text: string } = $props();
</script>

<a {href} class="flex min-h-11 items-center self-start text-sm underline underline-offset-4">
  {text}
</a>
