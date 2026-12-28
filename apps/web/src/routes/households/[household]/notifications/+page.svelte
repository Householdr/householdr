<script lang="ts">
  import { resolve } from '$app/paths';
  import PastDay from '#lib/components/PastDay.svelte';
  import { useNotifications } from '#lib/hooks/use-notifications.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, params }: PageProps = $props();
  const list = useNotifications(() => data);
  /** Where each kind leads, to act on it. */
  const pages = $derived({
    household: resolve('/households/[household]', params),
    plan: resolve('/households/[household]/plan', params),
    approvals: resolve('/households/[household]/approvals', params),
  });
</script>

<svelte:head>
  <title>{m['notifications.page-title']({ household: data.household })}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 id="notifications" class="text-2xl font-semibold">{m['notifications.title']()}</h1>
  <p class="wrap-break-word">{m['notifications.intro']({ household: data.household })}</p>
  <a
    href={resolve('/notification-settings')}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['notifications.settings']()}
  </a>

  {#if list.notifications.length > 0}
    <ul aria-labelledby="notifications" class="flex flex-col divide-y rounded-lg border">
      {#each list.notifications as notification (notification.id)}
        <!-- Far enough apart that pressing the link doesn't show the exact day instead (UI-8). -->
        <li class="flex flex-col gap-3 p-4">
          <!-- Each leads to where it can be acted on (ADR-0014 §7, clarification). -->
          <a
            href={pages[notification.leadsTo]}
            class="flex min-h-11 items-center self-start underline underline-offset-4"
          >
            {notification.said}
          </a>
          <!-- The day only, never the time, as in the activity log (ADR-0018 §3). -->
          <span class="text-sm text-muted-foreground"><PastDay {...notification.day} /></span>
        </li>
      {/each}
    </ul>
  {:else}
    <p>{m['notifications.none']()}</p>
  {/if}

  <a
    href={resolve('/households/[household]', params)}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['settings.back']()}
  </a>
</main>
