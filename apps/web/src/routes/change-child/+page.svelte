<script lang="ts">
  import { resolve } from '$app/paths';
  import Add from '#lib/components/Add.svelte';
  import Card from '#lib/components/Card.svelte';
  import ChildrenHere from '#lib/components/ChildrenHere.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import Row from '#lib/components/Row.svelte';
  import userCircle from '#lib/icons/user-circle.js';
  import userPlus from '#lib/icons/user-plus.js';
  import { m } from '#lib/paraglide/messages.js';
  import { trailStart } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  /** A guardian puts another child on the device, without anyone signing out (ADR-0010 §7). */
  const add = $derived([
    { href: resolve('/sign-in/device?child'), text: m['change-child.add'](), icon: userPlus },
  ]);
</script>

<svelte:head>
  <title>{m['change-child.page-title']()}</title>
</svelte:head>

<main class="page">
  <PageHeader title={m['change-child.title']()} trail={[trailStart(data.trailFrom)]}>
    {#snippet actions()}<Add choices={add} />{/snippet}
  </PageHeader>
  {#if form?.gone}
    <ErrorSummary heading={m['sign-in.failed']()} message={m['change-child.gone']()} />
  {/if}
  <Card>
    <p class="wrap-anywhere">{m['change-child.now']({ name: data.using.name })}</p>
    {#if data.resting.length > 0}
      <ChildrenHere resting={data.resting} />
    {:else}
      <p>{m['change-child.nobody']()}</p>
    {/if}
    <ul class="rows">
      <Row href={resolve('/sign-in')} text={m['change-child.other']()} icon={userCircle} />
    </ul>
  </Card>
</main>
