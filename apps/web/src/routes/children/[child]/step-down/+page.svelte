<script lang="ts">
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { enhance } from '#lib/enhance.js';
  import { useOneSubmit } from '#lib/hooks/use-one-submit.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  // A refusal shows with the page loaded again, which says what is in the way.
  const submit = useOneSubmit()(({ update }) => update({ refreshAll: true }));
  const name = $derived(data.name);
  /** What is in the way, in words. */
  const problem = $derived.by(() => {
    if (data.last) return m['stop-guarding.last']({ name });
    if (data.waitDays) return m['recovery-wait.action']({ count: data.waitDays });
    return data.confirm ? m['remove.confirm']() : undefined;
  });
</script>

<svelte:head>
  <title>{m['stop-guarding.page-title']({ name })}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold wrap-anywhere">{m['stop-guarding.title']({ name })}</h1>
  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form && problem}
      <ErrorSummary heading={m['stop-guarding.failed']()} message={problem} />
    {/if}
  {/key}
  <p class="wrap-anywhere">{m['stop-guarding.goes']({ name })}</p>
  <p class="wrap-anywhere">{m['stop-guarding.stays']({ name })}</p>

  {#if problem}
    {#if !form}
      <p class="wrap-anywhere">{problem}</p>
    {/if}
    {#if data.last}
      <a
        href={resolve('/children/[child]/guardians', params)}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['co-guardians.invite-title']()}
      </a>
    {:else if !data.waitDays}
      <!-- This needs a recent sign-in (ADR-0010 §6); the security page says so. -->
      <a
        href={resolve('/security?confirm=child-request')}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['remove.confirm-link']()}
      </a>
    {/if}
  {:else}
    <form method="POST" use:enhance={submit}>
      <Button type="submit" variant="destructive" class="h-auto min-h-11 w-full">
        <span class="min-w-0 whitespace-normal">{m['stop-guarding.submit']()}</span>
      </Button>
    </form>
  {/if}

  <a
    href={resolve('/children')}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['children.title']()}
  </a>
</main>
