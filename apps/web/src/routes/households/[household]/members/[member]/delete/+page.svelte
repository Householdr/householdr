<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { confirmFirst } from '#lib/after-sign-in.js';
  import AskGuardians from '#lib/components/AskGuardians.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';
  import { memberTrail, sectionLink } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  /** Where the reader came from: a former member has no page, and stands on the balances only. */
  const trail = $derived(
    data.name === null
      ? [sectionLink(data.alone ? 'household' : 'balances', params.household)]
      : memberTrail(params, data.name),
  );
  /** What the page says: a former member isn't named (ADR-0018 §2, clarification). */
  const words = $derived.by(() => {
    const { name, household } = data;
    if (name === null) {
      return {
        pageTitle: m['delete-former.page-title']({ household }),
        title: m['delete-former.title'](),
        intro: m['delete-former.intro'](),
        history: data.alone ? m['delete-former.history-alone']() : m['delete-former.history'](),
        consent: data.birthDate ? m['delete-former.consent']() : m['delete-former.consent-name'](),
        logged: data.alone ? m['delete-former.logged-alone']() : m['delete-former.logged'](),
        guarded: m['delete-former.guarded'](),
      };
    }
    return {
      pageTitle: m['delete-profile.page-title']({ name, household }),
      title: m['delete-profile.title']({ name }),
      intro: m['delete-profile.intro']({ name, household }),
      history: m['delete-profile.history']({ name }),
      consent: data.birthDate
        ? m['delete-profile.consent']({ name })
        : m['delete-profile.consent-name']({ name }),
      logged: m['remove.logged'](),
      guarded: m['profile.guarded']({ name }),
    };
  });
</script>

<svelte:head>
  <title>{words.pageTitle}</title>
</svelte:head>

<main class="page">
  <PageHeader title={words.title} {trail} />

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.later}
      <ErrorSummary
        heading={m['guardian-requests.not-asked']()}
        message={m['guardian-requests.later']()}
      />
    {/if}
  {/key}

  <Card>
    {#if data.asks && data.name !== null}
      <!-- Nothing happens before the others agree (ADR-0029). -->
      <p class="wrap-anywhere">{m['guardian-requests.deletes-profile']({ name: data.name })}</p>
    {:else}
      <p>{words.intro}</p>
      <p>{words.history}</p>
    {/if}
    {#if data.consent}
      <!-- The consent record outlives the profile (ADR-0012 §2, §5). -->
      <p>
        {words.consent}
      </p>
    {/if}
    {#if data.logged}
      <p>{words.logged}</p>
    {/if}

    {#if data.asks}
      <AskGuardians asked={data.asked} confirm={data.confirm}>
        <form method="POST" use:enhance>
          <Button type="submit" name="ask" value="yes" class="wide-on-phone">
            <span class="min-w-0 whitespace-normal">{m['guardian-requests.ask']()}</span>
          </Button>
        </form>
      </AskGuardians>
    {:else if data.guarded}
      <p>{words.guarded}</p>
    {:else if data.confirm}
      <!-- Deleting a profile needs a recent sign-in (ADR-0010 §6). -->
      <p>{m['remove.confirm']()}</p>
      <Button
        href={resolve(confirmFirst('delete-profile', page.url.pathname))}
        class="wide-on-phone"
      >
        {m['remove.confirm-link']()}
      </Button>
    {:else}
      <form method="POST" use:enhance class="flex flex-col gap-4">
        <div class="flex flex-wrap gap-2">
          <Button type="submit" variant="destructive" class="wide-on-phone">
            {words.title}
          </Button>
          <Button href={trail.at(-1)?.href} variant="outline" class="wide-on-phone">
            {m['cancel']()}
          </Button>
        </div>
      </form>
    {/if}
  </Card>
</main>
