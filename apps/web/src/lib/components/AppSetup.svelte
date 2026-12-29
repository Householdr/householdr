<script lang="ts">
  import type { Snippet } from 'svelte';
  import QrCode from '#lib/components/QrCode.svelte';
  import { m } from '#lib/paraglide/messages.js';
  import type { AppSetup } from '#lib/app-setup.js';

  /**
   * Setting up an authenticator app, step by step (ADR-0010 §2): scan the code or type the key, and
   * then `children`, where its first code goes.
   */
  let { setup, children }: { setup: AppSetup; children: Snippet } = $props();

  /** The setup key in groups of four, easier to read and type; apps ignore the spaces. */
  const groupsOfFour = /.{1,4}/g;
  const grouped = (key: string) => key.match(groupsOfFour)?.join(' ') ?? key;
</script>

<ol class="flex list-decimal flex-col gap-4 ps-5">
  <li>
    <div class="flex flex-col gap-2">
      <p>{m['security.setup-scan']()}</p>
      <QrCode size={setup.qr.size} path={setup.qr.path} label={m['security.setup-qr']()} />
    </div>
  </li>
  <li>
    <div class="flex flex-col gap-2">
      <p>{m['security.setup-key']()}</p>
      <p><code class="font-mono">{grouped(setup.key)}</code></p>
    </div>
  </li>
  <li>{@render children()}</li>
</ol>
