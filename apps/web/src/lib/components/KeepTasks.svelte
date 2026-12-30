<script lang="ts">
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useScripted } from '#lib/hooks/use-scripted.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  interface Props {
    /** Whether this browser keeps their tasks now. */
    on: boolean;
    /** Whether several children use this device, where it doesn't work. */
    shared: boolean;
    /** For how many days without a connection it shows them. */
    days: number;
    /** Whether the page came anew after changing it. */
    saved: boolean;
  }
  // Whether this browser keeps the reader's own tasks, on the account page (ADR-0050 §1).
  let { on, shared, days, saved }: Props = $props();
  // Only a browser that runs scripts can keep anything (ADR-0050 §4).
  const page = useScripted();
</script>

<p role="status" class="empty:hidden">
  {saved ? (on ? m['kept.turned-on']() : m['kept.turned-off']()) : ''}
</p>
<p>{m['kept.what']()}</p>
<p>{m['kept.who']()}</p>
<p>{m['kept.how-long']({ count: days })}</p>
{#if shared}
  <p>{m['kept.shared']()}</p>
{:else if !page.scripted}
  <noscript><p>{m['kept.no-script']()}</p></noscript>
{:else}
  <form method="POST" action="?/keepTasks" use:enhance class="flex flex-col print:hidden">
    <input type="hidden" name="keep" value={on ? 'off' : 'on'} />
    <Button type="submit" variant="outline" class="wide-on-phone">
      {on ? m['kept.turn-off']() : m['kept.turn-on']()}
    </Button>
  </form>
{/if}
