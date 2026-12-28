<script lang="ts">
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';

  interface Props {
    /** Whether children use this device too, whom signing out leaves on it (ADR-0010 §7). */
    childrenStay: boolean;
  }

  /** Signs out of this device, after the page itself (ADR-0010 §6, clarification). */
  let { childrenStay }: Props = $props();
</script>

<!-- In line with the page above it, whose column may be narrow. -->
<footer class="mx-auto flex w-full max-w-lg flex-col gap-3 px-4 pb-12 [main.max-w-sm~&]:max-w-sm">
  {#if childrenStay}
    <p>{m['security.children-stay']()}</p>
  {/if}
  <form method="POST" action={resolve('/security?/signOut')} data-send-anyway use:enhance>
    <Button type="submit" variant="outline">{m['security.sign-out']()}</Button>
  </form>
</footer>
