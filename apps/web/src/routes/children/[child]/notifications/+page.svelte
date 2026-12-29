<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import NotificationSettingsForm from '#lib/components/NotificationSettingsForm.svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { trailStart } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['children.notifications-page-title']({ name: data.name })}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['children.notifications-title']({ name: data.name })}
    trail={[
      trailStart(data.trailFrom),
      { href: resolve('/account'), text: m['account.title']() },
      { href: resolve('/children'), text: m['children.title']() },
    ]}
  />
  <Card>
    <p>{m['children.notifications-intro']()}</p>
    <NotificationSettingsForm
      preferences={data.preferences}
      offered={data.offered}
      {form}
      locale={data.locale}
      child
    />
  </Card>
</main>
