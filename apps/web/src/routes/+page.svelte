<script lang="ts">
  import { resolve } from '$app/paths';
  import { calendarDay } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { Role } from '@householdr/application';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();

  /** A role in words. */
  const roles: Record<Role, () => string> = {
    head: m['household.head'],
    adult: m['household.adult'],
    child: m['household.child'],
  };
</script>

<svelte:head>
  <title>{m['home.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['home.title']()}</h1>

  <p role="status" class="empty:hidden">
    {data.left ? m['home.left']() : data.closed ? m['home.closed']() : ''}
  </p>

  {#if data.households.length > 0}
    <ul class="flex flex-col divide-y rounded-lg border">
      {#each data.households as household (household.id)}
        <li class="flex flex-col gap-1 p-4">
          <a
            href={resolve(
              household.settingUp ? '/households/[household]/setup' : '/households/[household]',
              { household: household.id },
            )}
            data-sveltekit-reload={household.settingUp || undefined}
            class="flex min-h-11 items-center self-start font-medium wrap-anywhere underline underline-offset-4"
          >
            {household.name}
          </a>
          <span class="text-sm text-muted-foreground">{roles[household.role]()}</span>
        </li>
      {/each}
    </ul>
  {:else}
    <p>{m['home.none']()}</p>
    <p>{m['home.invitation']()}</p>
    {#if data.mayStart}<p>{m['home.start']()}</p>{/if}
  {/if}

  {#if data.restorable.length > 0}
    <!-- Its heads can restore a household for 14 days after it closed (ADR-0012 §6). -->
    <section aria-labelledby="closed-households" class="flex flex-col gap-2">
      <h2 id="closed-households" class="text-lg font-semibold">{m['home.closed-title']()}</h2>
      <ul class="flex flex-col divide-y rounded-lg border">
        {#each data.restorable as household (household.id)}
          <li class="flex flex-col gap-1 p-4">
            <a
              href={resolve('/closed-households/[id]', { id: household.id })}
              class="flex min-h-11 items-center self-start font-medium wrap-anywhere underline underline-offset-4"
            >
              {household.name}
            </a>
            <span class="text-sm text-muted-foreground">
              {m['home.deleted-on']({ day: calendarDay(household.deletedOn, data.locale) })}
            </span>
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if data.mayStart}
    <a
      href={resolve('/households/new')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['new-household.title']()}
    </a>
  {/if}

  <a
    href={resolve('/account')}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['account.title']()}
  </a>
  <a
    href={resolve('/security')}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['security.title']()}
  </a>
  {#if data.mayChangeChild}
    <a
      href={resolve('/change-child')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['change-child.title']()}
    </a>
  {/if}
</main>
