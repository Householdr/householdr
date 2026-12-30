<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import { enhance } from '#lib/enhance.js';
  import { useSignOut } from '#lib/hooks/use-sign-out.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  interface Props {
    action: string;
    /** Its button. */
    children: Snippet;
  }

  /**
   * Every form that signs out of this device. By `data-signs-out`, what this browser keeps of someone's
   * tasks asks about those not sent yet, and goes (ADR-0050 §3, §5).
   */
  let { action, children }: Props = $props();
  const signingOut = useSignOut();
  const inView: Attachment = (said) => {
    said.scrollIntoView({ block: 'nearest' });
  };
</script>

<form method="POST" {action} data-signs-out data-send-anyway use:enhance={signingOut.submit}>
  {@render children()}
</form>
{#if signingOut.unreached}
  <!-- The menu may be higher than a small window, with this at its end. -->
  <p role="alert" {@attach inView}>
    {m['security.sign-out-unreached']()}
    {signingOut.tasksGone ? m['kept.gone-here']() : ''}
  </p>
{/if}
