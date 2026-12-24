<script lang="ts">
  import { enhance } from '$app/forms';
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import PastDay from '#lib/components/PastDay.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { useApprovals } from '#lib/hooks/use-approvals.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  const approvals = useApprovals(
    () => data,
    () => form,
  );
  /** The list's heading, which takes the focus once a task leaves the list. */
  let heading = $state<HTMLElement>();
</script>

<svelte:head>
  <title>{m['approvals.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <div class="flex flex-col gap-2">
    <h1 class="text-2xl font-semibold">{m['approvals.title']()}</h1>
    <p>{m['approvals.intro']()}</p>
  </div>

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if approvals.problem}
      <ErrorSummary heading={m['approvals.failed']()} message={approvals.problem} />
    {/if}
  {/key}
  <p role="status" class="wrap-break-word empty:hidden">{approvals.status}</p>

  <section aria-labelledby="waiting" class="flex flex-col gap-4">
    <h2 id="waiting" bind:this={heading} tabindex="-1" class="text-lg font-semibold">
      {m['approvals.waiting']()}
    </h2>
    {#if approvals.waiting.length > 0}
      {#if approvals.waiting.some(({ notDone }) => notDone)}
        <p>{m['approvals.not-done-hint']()}</p>
      {/if}
      <ul aria-labelledby="waiting" class="flex flex-col divide-y rounded-lg border">
        {#each approvals.waiting as item (item.id)}
          <li class="flex flex-col gap-3 p-4">
            <div class="flex flex-col gap-1">
              <span class="font-medium wrap-break-word">{item.task}</span>
              <span class="wrap-break-word">{item.by}</span>
              <!-- The day only, never the time (ADR-0018 §3). -->
              <span class="text-sm text-muted-foreground"><PastDay {...item.day} /></span>
            </div>
            <div class="flex flex-wrap gap-3">
              <form
                method="POST"
                action="?/approve"
                use:enhance={approvals.thenFocus(() => heading)}
              >
                <input type="hidden" name="completion" value={item.id} />
                <Button type="submit" aria-label={item.approve}>{m['approvals.approve']()}</Button>
              </form>
              {#if item.notDone}
                <form
                  method="POST"
                  action="?/notDone"
                  use:enhance={approvals.thenFocus(() => heading)}
                >
                  <input type="hidden" name="completion" value={item.id} />
                  <Button type="submit" variant="outline" aria-label={item.notDone}>
                    {m['approvals.not-done']()}
                  </Button>
                </form>
              {/if}
            </div>
          </li>
        {/each}
      </ul>
    {:else}
      <p>{m['approvals.none']()}</p>
    {/if}
  </section>

  <section aria-labelledby="children" class="flex flex-col gap-4">
    <h2 id="children" class="text-lg font-semibold">{m['approvals.children']()}</h2>
    {#if data.children.length > 0}
      <p>{m['approvals.turn-off-hint']()}</p>
      <ul aria-labelledby="children" class="flex flex-col divide-y rounded-lg border">
        {#each data.children as child (child.id)}
          <li class="flex flex-wrap items-center justify-between gap-3 p-4">
            <div class="flex min-w-0 flex-col gap-1">
              <span class="font-medium wrap-break-word">{child.name}</span>
              <span class="text-sm text-muted-foreground">
                {child.needsApproval ? m['approvals.is-on']() : m['approvals.is-off']()}
              </span>
            </div>
            <form method="POST" action="?/set" use:enhance={approvals.thenFocus()}>
              <input type="hidden" name="member" value={child.id} />
              <input type="hidden" name="approval" value={child.needsApproval ? 'off' : 'on'} />
              <Button
                type="submit"
                variant="outline"
                aria-label={child.needsApproval
                  ? m['approvals.turn-off-label']({ name: child.name })
                  : m['approvals.turn-on-label']({ name: child.name })}
              >
                {child.needsApproval ? m['approvals.turn-off']() : m['approvals.turn-on']()}
              </Button>
            </form>
          </li>
        {/each}
      </ul>
    {:else}
      <p>{m['approvals.no-children']()}</p>
    {/if}
  </section>

  <a
    href={resolve('/households/[household]', params)}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['settings.back']()}
  </a>
</main>
