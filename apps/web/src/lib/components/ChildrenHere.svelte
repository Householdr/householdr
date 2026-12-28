<script lang="ts">
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import { m } from '#lib/paraglide/messages.js';

  interface Props {
    /** The children resting on this device, by the session a tap opens. */
    resting: { id: string; name: string }[];
  }

  let { resting }: Props = $props();
</script>

<!-- A tap opens a child's account: a guardian accepted that for this device (ADR-0010 §7). -->
<ul class="flex flex-col gap-2">
  {#each resting as { id, name } (id)}
    <li>
      <!-- Without `enhance`, so nothing of the last child's page stays. -->
      <form method="POST" action={resolve('/change-child')}>
        <input type="hidden" name="child" value={id} />
        <Button
          type="submit"
          variant="outline"
          class="h-auto min-h-11 w-full wrap-anywhere whitespace-normal"
        >
          {m['change-child.open']({ name })}
        </Button>
      </form>
    </li>
  {/each}
</ul>
