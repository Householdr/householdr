<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { confirmFirst } from '#lib/after-sign-in.js';
  import InvitationLink from '#lib/components/InvitationLink.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { memberLink } from '#lib/invitation-words.js';
  import { m } from '#lib/paraglide/messages.js';
  import { memberTrail } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();

  /** What the last change to the invitation did, or why it didn't (UI-12). */
  const invitationStatus = $derived.by(() => {
    if (form?.later) return m['household.invite-later']();
    return form?.revoked ? m['unlink.revoked']() : '';
  });

  /**
   * Who learns of it. A managed account has no mailbox: a child's guardians get the e-mail, and at 18
   * nobody does (ADR-0010 §7).
   */
  const told = $derived.by(() => {
    if (data.managedChild) {
      return data.logged ? m['unlink.logged-child']() : m['unlink.told-child']();
    }
    if (data.account.email === null) return data.logged ? m['unlink.logged-only']() : '';
    return data.logged ? m['unlink.logged']() : m['unlink.told']();
  });
</script>

<svelte:head>
  <title>{m['unlink.page-title']({ name: data.name, household: data.household })}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['unlink.title']({ name: data.name })}
    trail={memberTrail(params, data.name)}
  />

  <Card>
    <!-- None for a managed account, which joined through nobody's invitation (ADR-0010 §7). -->
    {#if data.account.email !== null}
      <p class="wrap-break-word">
        {m['household.joined-as']({ name: data.account.name, email: data.account.email })}
      </p>
    {/if}
    <!-- What both do (ADR-0030 §3). -->
    <p>{m['unlink.stays']({ name: data.name })}</p>
    <p>{m['unlink.goes']()}</p>
    {#if told}<p>{told}</p>{/if}
  </Card>

  {#if data.confirm}
    <!-- Both need a recent sign-in (ADR-0010 §6); the security page says so. -->
    <Card>
      <p>{m['remove.confirm']()}</p>
      <Button
        href={resolve(confirmFirst('unlink-account', page.url.pathname))}
        class="wide-on-phone"
      >
        {m['remove.confirm-link']()}
      </Button>
    </Card>
  {:else}
    {#if data.invitable}
      <Card as="section" aria-labelledby="again">
        <h2 id="again" class="text-lg font-semibold">{m['unlink.again-title']()}</h2>
        <p>{m['unlink.again']({ name: data.name })}</p>
        <p role="status" class="empty:hidden">{invitationStatus}</p>
        {#if form?.link}
          <InvitationLink
            link={form.link}
            qr={form.qr}
            words={memberLink({ name: data.name, household: data.household })}
          />
        {:else if data.invited}
          <p>{m['unlink.waiting']()}</p>
        {/if}
        <div class="flex flex-wrap gap-2">
          <form method="POST" action="?/invite" use:enhance>
            <Button type="submit" variant="outline">
              {data.invited
                ? m['household.new-link']({ name: data.name })
                : m['unlink.invite']({ name: data.name })}
            </Button>
          </form>
          {#if data.invited}
            <form method="POST" action="?/revoke" use:enhance>
              <Button type="submit" variant="ghost">
                {m['household.revoke']({ name: data.name })}
              </Button>
            </form>
          {/if}
        </div>
      </Card>
    {/if}

    <Card as="section" aria-labelledby="unlink">
      <h2 id="unlink" class="text-lg font-semibold">
        {data.managedChild ? m['unlink.child-title']() : m['unlink.now-title']()}
      </h2>
      <p>
        {data.managedChild === 'device'
          ? m['unlink.child']({ name: data.name })
          : m['unlink.now']({ name: data.name })}
      </p>
      <form method="POST" action="?/unlink" use:enhance>
        <div class="flex flex-wrap gap-2">
          <Button type="submit" variant="destructive" class="wide-on-phone">
            {m['unlink.submit']()}
          </Button>
          <Button
            href={resolve('/households/[household]/members/[member]', params)}
            variant="outline"
            class="wide-on-phone"
          >
            {m['cancel']()}
          </Button>
        </div>
      </form>
    </Card>
  {/if}
</main>
