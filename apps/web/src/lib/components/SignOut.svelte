<script lang="ts">
  import type { Attachment } from 'svelte/attachments';
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useSignOut } from '#lib/hooks/use-sign-out.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  interface Props {
    /** Whether children use this device too, whom signing out leaves on it (ADR-0010 §7). */
    childrenStay: boolean;
  }

  /** Signs out of this device (ADR-0010 §6, ADR-0048 §2). */
  let { childrenStay }: Props = $props();
  const signingOut = useSignOut();
  const inView: Attachment = (said) => {
    said.scrollIntoView({ block: 'nearest' });
  };
</script>

<div class="flex flex-col gap-3">
  {#if childrenStay}
    <p>{m['security.children-stay']()}</p>
  {/if}
  <form
    method="POST"
    action={resolve('/security?/signOut')}
    data-send-anyway
    use:enhance={signingOut.submit}
  >
    <Button type="submit" variant="outline" class="w-full">{m['security.sign-out']()}</Button>
  </form>
  {#if signingOut.unreached}
    <!-- The menu may be higher than a small window, with this at its end. -->
    <p role="alert" {@attach inView}>
      {m['security.sign-out-unreached']()}
      {signingOut.tasksGone ? m['kept.gone-here']() : ''}
    </p>
  {/if}
</div>
