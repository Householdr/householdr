<script lang="ts">
  import { resolve } from '$app/paths';
  import CalendarAddress from '#lib/components/CalendarAddress.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { trailStart } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['own-calendar.page-title']()}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['own-calendar.title']()}
    trail={[trailStart(data.trailFrom), { href: resolve('/account'), text: m['account.title']() }]}
    status={form?.ended ? m['own-calendar.ended']() : ''}
  />
  <CalendarAddress
    calendar={data.calendar}
    waitDays={data.waitDays}
    locale={data.locale}
    sent={form ?? undefined}
  />
</main>
