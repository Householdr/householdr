<script lang="ts">
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';

  /** Signs out of this device, after the page itself (ADR-0010 §6, clarification). */
</script>

<footer class="mx-auto w-full max-w-lg px-4 pb-12">
  <form method="POST" action={resolve('/security?/signOut')} data-send-anyway use:enhance>
    <Button type="submit" variant="outline">{m['security.sign-out']()}</Button>
  </form>
</footer>
