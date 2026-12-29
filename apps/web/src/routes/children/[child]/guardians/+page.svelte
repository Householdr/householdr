<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import InvitationLink from '#lib/components/InvitationLink.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { guardianLink } from '#lib/invitation-words.js';
  import { m } from '#lib/paraglide/messages.js';
  import { trailStart } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  const name = $derived(data.name);
</script>

<svelte:head>
  <title>{m['co-guardians.page-title']({ name })}</title>
</svelte:head>

<main class="page">
  <PageHeader
    id="guardians"
    title={m['co-guardians.title']({ name })}
    trail={[
      trailStart(data.trailFrom),
      { href: resolve('/account'), text: m['account.title']() },
      { href: resolve('/children'), text: m['children.title']() },
    ]}
  />
  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.problem}
      <ErrorSummary
        heading={m['co-guardians.failed']()}
        message={form.problem === 'later'
          ? m['co-guardians.later']()
          : m['child-birth-date.by-operator']()}
      />
    {/if}
  {/key}
  <Card>
    <ul aria-labelledby="guardians" class="rows">
      {#each data.guardians as guardian, index (index)}
        <li class="p-4 wrap-anywhere">
          {guardian.me ? m['co-guardians.me']({ name: guardian.name }) : guardian.name}
        </li>
      {/each}
    </ul>
    <p>{m['co-guardians.together']()}</p>

    <section aria-labelledby="invite" class="flex flex-col gap-4">
      <h2 id="invite" class="text-lg font-semibold">{m['co-guardians.invite-title']()}</h2>
      <p class="wrap-anywhere">{m['co-guardians.invite']({ name })}</p>
      <p role="status" class="empty:hidden">{form?.revoked ? m['co-guardians.revoked']() : ''}</p>
      {#if form?.link}
        <InvitationLink link={form.link} qr={form.qr} words={guardianLink()} />
      {:else if data.daysLeft !== null}
        <p>{m['household.link-out']({ count: data.daysLeft })}</p>
      {/if}
      {#if data.confirm}
        <!-- A link needs a recent sign-in (ADR-0010 §6); the security page says so. -->
        <p>{m['remove.confirm']()}</p>
        <Button href={resolve('/security?confirm=child-request')} class="wide-on-phone">
          {m['remove.confirm-link']()}
        </Button>
      {/if}
      <div class="flex flex-wrap gap-2 empty:hidden">
        {#if !data.confirm}
          <form method="POST" action="?/invite" use:enhance>
            <Button type="submit" variant="outline">
              {data.daysLeft === null ? m['co-guardians.make']() : m['co-guardians.make-new']()}
            </Button>
          </form>
        {/if}
        {#if data.daysLeft !== null}
          <form method="POST" action="?/revoke" use:enhance>
            <Button type="submit" variant="ghost">{m['co-guardians.revoke']()}</Button>
          </form>
        {/if}
      </div>
    </section>
  </Card>
</main>
