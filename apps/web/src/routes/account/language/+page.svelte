<script lang="ts">
  import { resolve } from '$app/paths';
  import CultureChoice from '#lib/components/CultureChoice.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { trailStart } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['account.culture-page-title']()}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['account.culture-title']()}
    trail={[trailStart(data.trailFrom), { href: resolve('/account'), text: m['account.title']() }]}
    status={data.saved && !form ? m['account.language-saved']() : ''}
  />
  <CultureChoice
    languages={data.languages}
    culture={data.culture}
    version={data.version}
    refused={form ?? undefined}
    locale={data.locale}
  />
</main>
