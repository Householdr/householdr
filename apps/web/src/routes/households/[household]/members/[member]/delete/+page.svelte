<script lang="ts">
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, params }: PageProps = $props();
  /** What the page says: a former member isn't named (ADR-0018 §2, clarification). */
  const words = $derived.by(() => {
    const { name, household } = data;
    if (name === null) {
      return {
        pageTitle: m['delete-former.page-title']({ household }),
        title: m['delete-former.title'](),
        intro: m['delete-former.intro'](),
        history: m['delete-former.history'](),
        consent: data.birthDate ? m['delete-former.consent']() : m['delete-former.consent-name'](),
        logged: m['delete-former.logged'](),
        guarded: m['delete-former.guarded'](),
        back: m['delete-former.back'](),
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
      back: m['remove.keep']({ name }),
    };
  });
</script>

<svelte:head>
  <title>{words.pageTitle}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold wrap-break-word">
    {words.title}
  </h1>

  <p>{words.intro}</p>
  <p>{words.history}</p>
  {#if data.consent}
    <!-- The consent record outlives the profile for a year (ADR-0012 §2, §5). -->
    <p>
      {words.consent}
    </p>
  {/if}
  {#if data.logged}
    <p>{words.logged}</p>
  {/if}

  {#if data.guarded}
    <p>{words.guarded}</p>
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
        {words.title}
      </Button>
    </form>
  {/if}

  <a
    href={resolve(
      data.name === null ? '/households/[household]/balances' : '/households/[household]',
      params,
    )}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {words.back}
  </a>
</main>
