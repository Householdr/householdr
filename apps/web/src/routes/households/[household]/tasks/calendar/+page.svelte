<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import SetupContinue from '#lib/components/SetupContinue.svelte';
  import SetupStep from '#lib/components/SetupStep.svelte';
  import TaskDetails from '#lib/components/TaskDetails.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, params }: PageProps = $props();
</script>

<svelte:head>
  <title>{m['calendar.page-title']({ household: data.household })}</title>
</svelte:head>

<main class="page">
  {#if data.setup}
    <SetupStep step={5} tasks={data.setup.tasks} household={params.household} />
  {/if}
  <PageHeader
    id="calendar"
    title={m['calendar.title']()}
    trail={data.setup ? [] : [sectionLink('tasks', params.household)]}
  />

  {#if data.saved !== undefined}
    <p role="status" class="wrap-break-word">{m['calendar.saved']({ task: data.saved })}</p>
  {:else if data.added > 0}
    <p role="status">{m['tasks.added-from-catalogue']({ count: data.added })}</p>
  {/if}

  <Card>
    {#if data.tasks.length === 0}
      <p>{m['calendar.none']()}</p>
    {:else}
      <p>{m['calendar.intro']()}</p>
      <ul aria-labelledby="calendar" class="rows">
        {#each data.tasks as task (task.id)}
          <li class="flex flex-col gap-2 p-4">
            <span id="task-{task.id}" class="font-medium wrap-break-word">{task.name}</span>
            <!-- Its first time too, so that the days it is on until they are set are plain to see. -->
            <TaskDetails {task} first={!task.schedule} alone={data.alone} locale={data.locale} />
            <!-- Named with its task, as one of several such links (WCAG 2.4.4). -->
            <Button
              id="set-{task.id}"
              href={resolve('/households/[household]/tasks/calendar/[task]', {
                household: params.household,
                task: task.id,
              })}
              variant="outline"
              class="self-start"
              aria-labelledby="set-{task.id} task-{task.id}"
            >
              {m['calendar.set']()}
            </Button>
          </li>
        {/each}
      </ul>
    {/if}
  </Card>

  <!-- The step can be skipped: the tasks stay as they are (ADR-0007 §2). -->
  {#if data.setup}
    <SetupContinue step={5} household={params.household} />
  {:else}
    <Button href={resolve('/households/[household]/tasks', params)} class="wide-on-phone">
      {m['calendar.continue']()}
    </Button>
  {/if}
</main>
