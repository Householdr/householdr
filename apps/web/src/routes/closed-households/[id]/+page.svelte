<script lang="ts">
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { calendarDay } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['restore-household.page-title']({ household: data.name })}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold wrap-break-word">
    {m['restore-household.title']({ household: data.name })}
  </h1>
  <p>
    {m['restore-household.intro']({ day: calendarDay(data.deletedOn, data.locale) })}
  </p>
  <p>{m['restore-household.after']()}</p>

  {#if data.mayRestore}
    <form method="POST" use:enhance>
      <Button type="submit" class="w-full">{m['restore-household.submit']()}</Button>
    </form>
  {:else if data.waitDays}
    <!-- After a recovery with a code (ADR-0030 §2). -->
    <p>{m['recovery-wait.head']({ count: data.waitDays })}</p>
  {:else}
    <!-- A head acts with two factors (ADR-0010 §3). -->
    <p>{m['restore-household.two-factors']()}</p>
    <a
      href={resolve('/security')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['household.two-factors-link']()}
    </a>
  {/if}

  <a href={resolve('/')} class="flex min-h-11 items-center self-start underline underline-offset-4">
    {m['home.title']()}
  </a>
</main>
