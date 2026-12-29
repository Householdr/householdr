<script lang="ts">
  import { Button } from '#lib/components/ui/button/index.js';
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import PastDay from '#lib/components/PastDay.svelte';
  import { useNotifications } from '#lib/hooks/use-notifications.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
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

<main class="page">
  <PageHeader
    id="notifications"
    title={m['notifications.title']()}
    trail={[sectionLink('household', params.household)]}
    intro={m['notifications.intro']({ household: data.household })}
  >
    {#snippet actions()}
      <Button href={resolve('/notification-settings')} variant="outline" class="wide-on-phone">
        {m['notifications.settings']()}
      </Button>
    {/snippet}
  </PageHeader>
  <Card>
    {#if list.notifications.length > 0}
      <ul aria-labelledby="notifications" class="rows">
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
  </Card>
</main>
