<script lang="ts">
  import { enhance } from '$app/forms';
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, params }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['delete-profile.page-title']({ name: data.name, household: data.household })}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold wrap-break-word">
    {m['delete-profile.title']({ name: data.name })}
  </h1>

  <p>{m['delete-profile.intro']({ name: data.name, household: data.household })}</p>
  <p>{m['delete-profile.history']({ name: data.name })}</p>
  {#if data.consent}
    <!-- The consent record outlives the profile for a year (ADR-0012 §2, §5). -->
    <p>
      {data.birthDate
        ? m['delete-profile.consent']({ name: data.name })
        : m['delete-profile.consent-name']({ name: data.name })}
    </p>
  {/if}
  {#if data.logged}
    <p>{m['remove.logged']()}</p>
  {/if}

  {#if data.guarded}
    <p>{m['profile.guarded']({ name: data.name })}</p>
  {:else if data.confirm}
    <!-- Deleting a profile needs a recent sign-in (ADR-0010 §6). -->
    <p>{m['remove.confirm']()}</p>
    <a
      href={resolve('/security?confirm=delete-profile')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['remove.confirm-link']()}
    </a>
  {:else}
    <form method="POST" use:enhance class="flex flex-col gap-4">
      <Button type="submit" variant="destructive" class="w-full">
        {m['delete-profile.title']({ name: data.name })}
      </Button>
    </form>
  {/if}

  <a
    href={resolve('/households/[household]', params)}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['remove.keep']({ name: data.name })}
  </a>
</main>
