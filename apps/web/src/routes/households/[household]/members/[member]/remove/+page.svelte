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
  <title>{m['remove.page-title']({ name: data.name, household: data.household })}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['remove.title']({ name: data.name })}
    trail={memberTrail(params, data.name)}
  />

  <Card>
    <p>{m['remove.intro']({ name: data.name, household: data.household })}</p>
    <p>{m['remove.history']()}</p>
    {#if data.role === 'child' && data.hasAccount}
      <!-- A child's account and guardians aren't the household's (ADR-0010 §10). A profile alone has
           no account and is in no other household. -->
      <p>{m['remove.child']()}</p>
    {/if}
    {#if data.logged}
      <p>{m['remove.logged']()}</p>
    {/if}

    {#if data.confirm}
      <!-- Removing a member needs a recent sign-in (ADR-0010 §6); the security page says so. -->
      <p>{m['remove.confirm']()}</p>
      <Button
        href={resolve(confirmFirst('remove-member', page.url.pathname))}
        class="wide-on-phone"
      >
        {m['remove.confirm-link']()}
      </Button>
    {:else}
      <form method="POST" use:enhance class="flex flex-col gap-4">
        <div class="flex flex-wrap gap-2">
          <Button type="submit" variant="destructive" class="wide-on-phone">
            {m['remove.submit']({ name: data.name })}
          </Button>
          <Button
            href={resolve('/households/[household]/members/[member]', params)}
            variant="outline"
            class="wide-on-phone"
          >
            {m['remove.keep']({ name: data.name })}
          </Button>
        </div>
      </form>
    {/if}
  </Card>
</main>
