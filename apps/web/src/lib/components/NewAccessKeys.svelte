<script lang="ts">
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useNewAccessKeys } from '#lib/hooks/use-new-access-keys.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * Tells on every page that access keys were made for the account, until that was seen on this device
   * (ADR-0025 §2), or assistants connected (ADR-0053 §4): an e-mail is easy to miss.
   */
  let { keys }: { keys: { id: string; name: string; connection: boolean; mayMark: boolean }[] } =
    $props();
  const { seen } = useNewAccessKeys();

  /** What is new, and what it may do. */
  const told = ({ name, connection, mayMark }: (typeof keys)[number]) => {
    if (connection) {
      return mayMark
        ? m['access-keys.notice-connection-marks']({ name })
        : m['access-keys.notice-connection-reads']({ name });
    }
    return mayMark
      ? m['access-keys.notice-marks']({ name })
      : m['access-keys.notice-reads']({ name });
  };
</script>

<!-- In line with the page below it, whose column may be narrow. -->
<aside
  aria-label={keys.every(({ connection }) => connection)
    ? m['access-keys.notice-connection']()
    : m['access-keys.notice']()}
  class="mx-auto w-full max-w-lg px-4 pt-4 has-[~main.max-w-sm]:max-w-sm"
>
  <div class="flex flex-col gap-2 rounded-lg border bg-card p-4 wrap-break-word">
    {#each keys as key (key.id)}
      <p class="font-medium">{told(key)}</p>
    {/each}
    <p>{m['access-keys.notice-not-you']()}</p>
    <a
      href={resolve('/security#access-keys')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['access-keys.notice-link']()}
    </a>
    <form method="POST" action={resolve('/security?/seeKeys')} use:enhance={seen}>
      {#each keys as key (key.id)}
        <input type="hidden" name="key" value={key.id} />
      {/each}
      <Button type="submit" variant="outline">{m['access-keys.notice-seen']()}</Button>
    </form>
  </div>
</aside>
