<script lang="ts">
  import { enhance } from '$app/forms';
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import { deviceName } from '#lib/device-name.js';
  import { useChildren } from '#lib/hooks/use-children.svelte.js';
  import { listOf } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  const children = useChildren(
    () => form?.done ?? (data.deleted ? ('account-deleted' as const) : undefined),
  );

  const signedIn = (days: number) =>
    days < 1 ? m['children.signed-in-today']() : m['children.signed-in-days']({ count: days });
  const added = (days: number) =>
    days < 1 ? m['security.added-today']() : m['security.added-days']({ count: days });
</script>

<svelte:head>
  <title>{m['children.page-title']()}</title>
</svelte:head>

{#snippet row(
  child: string,
  { id, name, detail }: { id: string; name: string; detail: string },
  { action, field, label }: { action: string; field: string; label: string },
)}
  <li class="flex flex-wrap items-center justify-between gap-3 p-4">
    <div id="{field}-{id}" class="min-w-0">
      <p class="font-medium wrap-anywhere">{name}</p>
      <p class="text-sm text-muted-foreground">{detail}</p>
    </div>
    <!-- Signing a device out is never held back without a connection, as on the security page. -->
    <form
      method="POST"
      {action}
      data-send-anyway={field === 'session' ? '' : undefined}
      use:enhance={children.keepFocus(child)}
    >
      <input type="hidden" name="child" value={child} />
      <input type="hidden" name={field} value={id} />
      <Button type="submit" variant="outline" aria-describedby="child-{child} {field}-{id}">
        {label}
      </Button>
    </form>
  </li>
{/snippet}

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['children.title']()}</h1>
  <p role="status" class="empty:-mb-6">{children.statusOf()}</p>

  {#if data.children.length > 0}
    <p>{m['children.intro']()}</p>
  {:else if data.guards && data.waitDays}
    <p>{m['recovery-wait.action']({ count: data.waitDays })}</p>
  {:else if data.guards}
    <p>{m['children.two-factors']()}</p>
    <a
      href={resolve('/security')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['security.title']()}
    </a>
  {:else}
    <p>{m['children.none']()}</p>
  {/if}

  {#each data.children as child (child.id)}
    <section aria-labelledby="child-{child.id}" class="flex flex-col gap-4">
      <h2
        id="child-{child.id}"
        tabindex="-1"
        bind:this={children.headings[child.id]}
        class="text-lg font-semibold wrap-anywhere"
      >
        {child.name}
        <!-- In the heading, which names what is below it: it tells two children of one name apart. -->
        {#if child.households.length > 0}
          <span class="block text-sm font-normal text-muted-foreground">
            {listOf(child.households, getLocale())}
          </span>
        {/if}
      </h2>
      <h3 id="devices-{child.id}" class="font-semibold">{m['security.devices']()}</h3>
      {#if child.devices.length > 0}
        <ul
          aria-labelledby="child-{child.id} devices-{child.id}"
          class="flex flex-col divide-y rounded-lg border"
        >
          {#each child.devices as device (device.id)}
            {@render row(
              child.id,
              { id: device.id, name: deviceName(device), detail: signedIn(device.days) },
              { action: '?/signOutDevice', field: 'session', label: m['security.sign-out']() },
            )}
          {/each}
        </ul>
      {:else}
        <p>{m['children.no-devices']()}</p>
      {/if}
      {#if child.passkeys.length > 0}
        <h3 id="passkeys-{child.id}" class="font-semibold">{m['security.passkeys']()}</h3>
        <p>{m['children.passkeys-intro']()}</p>
        <ul
          aria-labelledby="child-{child.id} passkeys-{child.id}"
          class="flex flex-col divide-y rounded-lg border"
        >
          {#each child.passkeys as passkey (passkey.id)}
            {@render row(
              child.id,
              { id: passkey.id, name: deviceName(passkey), detail: added(passkey.days) },
              {
                ...{ action: '?/removePasskey', field: 'passkey' },
                label: m['security.remove-passkey'](),
              },
            )}
          {/each}
        </ul>
      {/if}
      <p role="status" class="empty:-mb-4">{children.statusOf(child.id)}</p>
      <a
        href={resolve('/children/[child]/notifications', { child: child.id })}
        aria-describedby="child-{child.id}"
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['notification-settings.title']()}
      </a>
      <a
        href={resolve('/children/[child]/delete', { child: child.id })}
        aria-describedby="child-{child.id}"
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['children.delete-account']()}
      </a>
    </section>
  {/each}

  <a
    href={resolve('/approve-device')}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['security.approve-device']()}
  </a>
</main>
