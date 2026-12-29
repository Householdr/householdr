<script lang="ts">
  import { resolve } from '$app/paths';
  import Add from '#lib/components/Add.svelte';
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import Row from '#lib/components/Row.svelte';
  import house from '#lib/icons/house.js';
  import usersThree from '#lib/icons/users-three.js';
  import { calendarDay } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { Role } from '@householdr/application';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();

  /** Starting a household, for whoever may. */
  const add = $derived(
    data.mayStart
      ? [{ href: resolve('/households/new'), text: m['new-household.title'](), icon: house }]
      : [],
  );

  /** A role in words. */
  const roles: Record<Role, () => string> = {
    head: m['household.head'],
    adult: m['household.adult'],
    child: m['household.child'],
  };
</script>

<svelte:head>
  <title>{m['home.page-title']()}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['home.title']()}
    status={data.left ? m['home.left']() : data.closed ? m['home.closed']() : ''}
  >
    {#snippet actions()}<Add choices={add} />{/snippet}
  </PageHeader>

  <Card>
    {#if data.households.length > 0}
      <!-- Where setting up resumes is an address that leads on, so it isn't loaded in place. -->
      <ul
        class="rows"
        data-sveltekit-reload={data.households.some(({ settingUp }) => settingUp) || undefined}
      >
        {#each data.households as household (household.id)}
          <Row
            href={resolve(
              household.settingUp ? '/households/[household]/setup' : '/households/[household]',
              { household: household.id },
            )}
            text={household.name}
            detail={roles[household.role]()}
            icon={house}
          />
        {/each}
      </ul>
    {:else}
      <p>{m['home.none']()}</p>
      <p>{m['home.invitation']()}</p>
      {#if data.mayStart}<p>{m['home.start']()}</p>{/if}
    {/if}
  </Card>

  {#if data.restorable.length > 0}
    <!-- Its heads can restore a household for 14 days after it closed (ADR-0012 §6). -->
    <Card as="section" aria-labelledby="closed-households">
      <h2 id="closed-households" class="text-lg font-semibold">{m['home.closed-title']()}</h2>
      <ul aria-labelledby="closed-households" class="rows">
        {#each data.restorable as household (household.id)}
          <Row
            href={resolve('/closed-households/[id]', { id: household.id })}
            text={household.name}
            detail={m['home.deleted-on']({ day: calendarDay(household.deletedOn, data.locale) })}
            icon={house}
          />
        {/each}
      </ul>
    </Card>
  {/if}

  {#if data.mayChangeChild}
    <!-- Never only in the menu (ADR-0049 §8). -->
    <Card>
      <ul class="rows">
        <Row href={resolve('/change-child')} text={m['change-child.title']()} icon={usersThree} />
      </ul>
    </Card>
  {/if}
</main>
