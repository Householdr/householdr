<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { confirmFirst } from '#lib/after-sign-in.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';
  import { memberTrail } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, params }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['propose-head.page-title']({ name: data.name, household: data.household })}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['propose-head.title']({ name: data.name })}
    trail={memberTrail(params, data.name)}
  />

  <Card>
    <p class="wrap-break-word">{m['propose-head.intro']({ name: data.name })}</p>
    <p>{m['propose-head.means']()}</p>
    <p>{m['propose-head.logged']()}</p>

    {#if data.confirm}
      <!-- It needs a recent sign-in (ADR-0010 §6); the security page says so. -->
      <p>{m['remove.confirm']()}</p>
      <Button href={resolve(confirmFirst('head-role', page.url.pathname))} class="wide-on-phone">
        {m['remove.confirm-link']()}
      </Button>
    {:else}
      <form method="POST" use:enhance class="flex flex-col gap-4">
        <Button type="submit" class="wide-on-phone">
          {m['propose-head.submit']({ name: data.name })}
        </Button>
      </form>
    {/if}
  </Card>
</main>
