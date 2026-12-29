<script lang="ts">
  import { resolve } from '$app/paths';
  import Add from '#lib/components/Add.svelte';
  import Card from '#lib/components/Card.svelte';
  import OneOffDetails from '#lib/components/OneOffDetails.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import SetupContinue from '#lib/components/SetupContinue.svelte';
  import SetupStep from '#lib/components/SetupStep.svelte';
  import TaskDetails from '#lib/components/TaskDetails.svelte';
  import TaskList from '#lib/components/TaskList.svelte';
  import TaskSearch from '#lib/components/TaskSearch.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { useTaskList } from '#lib/hooks/use-task-list.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { foundId } from '#lib/search.js';
  import type { PageProps } from './$types';

  let { data, params }: PageProps = $props();
  const list = useTaskList(
    () => data,
    () => params.household,
  );
  /** Whether this step of setting up can be finished, which is then the page's main button. */
  const continues = $derived(data.setup && data.tasks.length > 0);
  /** After a task is removed on its own page, or added from the catalogue, which lead back here. */
  const status = $derived.by(() => {
    if (data.removed) return m['tasks.removed']();
    return data.added > 0 ? m['tasks.added-from-catalogue']({ count: data.added }) : '';
  });
</script>

<svelte:head>
  <title>{m['tasks.page-title']({ household: data.household })}</title>
</svelte:head>

<main class="page">
  {#if data.setup}
    <SetupStep step={4} tasks={data.setup.tasks} household={params.household} />
  {/if}
  <PageHeader title={m['tasks.title']()} {status}>
    {#snippet actions()}
      <!-- Every member sees the areas, which group the tasks (ADR-0001 §1, clarification). -->
      <Button href={resolve('/households/[household]/tasks/areas', params)} variant="outline">
        {m['tasks.areas']()}
      </Button>
      <Add choices={list.choices} variant={continues ? 'outline' : 'default'} />
    {/snippet}
  </PageHeader>

  {#if continues}
    <SetupContinue step={4} household={params.household} />
  {/if}

  {#if list.searchable}
    <Card>
      <!-- What is sent goes in the address, so it is still there on the way back from a task. -->
      <form action="#{foundId}">
        <TaskSearch bind:search={list.search} found={list.found} />
      </form>
    </Card>
  {/if}

  {#if data.tasks.length === 0}
    <Card><p>{m['tasks.none']()}</p></Card>
  {:else if data.tasks.some(({ id }) => list.shown(id))}
    <Card>
      <TaskList
        title={m['tasks.title']()}
        groups={list.groups}
        shown={list.shown}
        when={m['tasks.how-often']()}
      >
        {#snippet details(id)}
          {@const task = data.tasks.find((each) => each.id === id)}
          {#if task}<TaskDetails {task} rest alone={data.alone} locale={data.locale} />{/if}
        {/snippet}
      </TaskList>
    </Card>
  {/if}

  {#if data.oneOffs.some(({ id }) => list.shown(id))}
    <Card as="section" aria-labelledby="one-offs">
      <h2 id="one-offs" class="text-lg font-semibold">{m['tasks.one-offs']()}</h2>
      <TaskList
        title={m['tasks.one-offs']()}
        groups={list.oneOffs}
        shown={list.shown}
        when={m['tasks.one-off-date']()}
      >
        {#snippet details(id)}
          {@const oneOff = data.oneOffs.find((each) => each.id === id)}
          {#if oneOff}<OneOffDetails {oneOff} rest locale={data.locale} />{/if}
        {/snippet}
      </TaskList>
    </Card>
  {/if}
</main>
