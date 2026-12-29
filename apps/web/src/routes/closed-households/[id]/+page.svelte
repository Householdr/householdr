<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { calendarDay } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import { trailStart } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['restore-household.page-title']({ household: data.name })}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['restore-household.title']({ household: data.name })}
    trail={[trailStart(null)]}
  />
  <Card>
    <p>
      {m['restore-household.intro']({ day: calendarDay(data.deletedOn, data.locale) })}
    </p>
    <p>{m['restore-household.after']()}</p>

    {#if data.mayRestore}
      <form method="POST" use:enhance>
        <Button type="submit" class="wide-on-phone">{m['restore-household.submit']()}</Button>
      </form>
    {:else if data.waitDays}
      <!-- After a recovery with a code (ADR-0030 §2). -->
      <p>{m['recovery-wait.head']({ count: data.waitDays })}</p>
    {:else}
      <!-- A head acts with two factors (ADR-0010 §3). -->
      <p>{m['restore-household.two-factors']()}</p>
      <Button href={resolve('/security')} class="wide-on-phone">
        {m['household.two-factors-link']()}
      </Button>
    {/if}
  </Card>
</main>
