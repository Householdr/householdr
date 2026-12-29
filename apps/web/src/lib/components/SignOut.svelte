<script lang="ts">
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';

  interface Props {
    /** Whether children use this device too, whom signing out leaves on it (ADR-0010 §7). */
    childrenStay: boolean;
  }

  /** Signs out of this device (ADR-0010 §6, ADR-0048 §2). */
  let { childrenStay }: Props = $props();
</script>

<div class="flex flex-col gap-3">
  {#if childrenStay}
    <p>{m['security.children-stay']()}</p>
  {/if}
  <form method="POST" action={resolve('/security?/signOut')} data-send-anyway use:enhance>
    <Button type="submit" variant="outline" class="w-full">{m['security.sign-out']()}</Button>
  </form>
</div>
