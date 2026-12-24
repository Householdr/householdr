<script lang="ts">
  import { resolve } from '$app/paths';
  import NotificationSettingsForm from '#lib/components/NotificationSettingsForm.svelte';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['children.notifications-page-title']({ name: data.name })}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold wrap-anywhere">
    {m['children.notifications-title']({ name: data.name })}
  </h1>
  <p>{m['children.notifications-intro']()}</p>
  <NotificationSettingsForm
    preferences={data.preferences}
    offered={data.offered}
    {form}
    locale={data.locale}
    child
  />
  <a
    href={resolve('/children')}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['children.title']()}
  </a>
</main>
