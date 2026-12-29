<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { enhance } from '#lib/enhance.js';
  import { useOneSubmit } from '#lib/hooks/use-one-submit.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { trailStart } from '#lib/sections.js';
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

<main class="page">
  <PageHeader
    title={m['stop-guarding.title']({ name })}
    trail={[
      trailStart(data.trailFrom),
      { href: resolve('/account'), text: m['account.title']() },
      { href: resolve('/children'), text: m['children.title']() },
    ]}
  />
  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form && problem}
      <ErrorSummary heading={m['stop-guarding.failed']()} message={problem} />
    {/if}
  {/key}
  <Card>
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
        <Button href={resolve('/security?confirm=child-request')} class="wide-on-phone">
          {m['remove.confirm-link']()}
        </Button>
      {/if}
    {:else}
      <form method="POST" use:enhance={submit}>
        <div class="flex flex-wrap gap-2">
          <Button type="submit" variant="destructive" class="wide-on-phone">
            <span class="min-w-0 whitespace-normal">{m['stop-guarding.submit']()}</span>
          </Button>
          <Button href={resolve('/children')} variant="outline" class="wide-on-phone">
            {m['cancel']()}
          </Button>
        </div>
      </form>
    {/if}
  </Card>
</main>
