<script lang="ts">
  import { resolve } from '$app/paths';
  import InvitationLink from '#lib/components/InvitationLink.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { memberLink } from '#lib/invitation-words.js';
  import { m } from '#lib/paraglide/messages.js';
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

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold wrap-break-word">{m['unlink.title']({ name: data.name })}</h1>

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

  {#if data.confirm}
    <!-- Both need a recent sign-in (ADR-0010 §6); the security page says so. -->
    <p>{m['remove.confirm']()}</p>
    <a
      href={resolve('/security?confirm=unlink-account')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['remove.confirm-link']()}
    </a>
  {:else}
    {#if data.invitable}
      <section aria-labelledby="again" class="flex flex-col gap-4">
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
      </section>
    {/if}

    <section aria-labelledby="unlink" class="flex flex-col gap-4">
      <h2 id="unlink" class="text-lg font-semibold">
        {data.managedChild ? m['unlink.child-title']() : m['unlink.now-title']()}
      </h2>
      <p>
        {data.managedChild === 'device'
          ? m['unlink.child']({ name: data.name })
          : m['unlink.now']({ name: data.name })}
      </p>
      <form method="POST" action="?/unlink" use:enhance>
        <Button type="submit" variant="destructive" class="w-full">{m['unlink.submit']()}</Button>
      </form>
    </section>
  {/if}

  <a
    href={resolve('/households/[household]/members/[member]', params)}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['unlink.back']({ name: data.name })}
  </a>
</main>
