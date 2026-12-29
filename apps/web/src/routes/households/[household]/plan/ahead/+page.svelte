<script lang="ts">
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import WorkDoneForm from '#lib/components/WorkDoneForm.svelte';
  import { useWorkDone } from '#lib/hooks/use-work-done.svelte.js';
  import { fullDay } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  const work = useWorkDone(
    () => data,
    () =>
      data.tasks.map(({ id, name, date }) => ({
        value: `${id}@${date}`,
        label: m['ahead.time']({ task: name, day: fullDay(date, data.locale) }),
      })),
    () => form,
    { done: m['ahead.done'], gone: m['ahead.not-next'] },
  );
</script>

<svelte:head>
  <title>{m['ahead.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <div class="flex flex-col gap-2">
    <h1 class="text-2xl font-semibold">{m['ahead.title']()}</h1>
    <p>{m['ahead.intro']()}</p>
    {#if !data.alone}
      <p>{m['ahead.counts']()}</p>
    {/if}
  </div>

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if work.problem}
      <ErrorSummary heading={m['plan.complete-failed']()} {...work.problem} />
    {/if}
  {/key}
  <p role="status" class="empty:hidden">{work.status}</p>

  {#if !data.planned}
    <p>{m['ahead.no-plan']()}</p>
  {:else if work.choices.length === 0}
    <p>{m['ahead.none']()}</p>
  {:else}
    <WorkDoneForm {work} hint={m['ahead.which-hint']()} alone={data.alone ? data.you : undefined} />
  {/if}

  <a
    href={resolve('/households/[household]/plan', params)}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['work.back']()}
  </a>
</main>
