<script lang="ts">
  import { resolve } from '$app/paths';
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import ListedTasks from '#lib/components/ListedTasks.svelte';
  import OpeningRow from '#lib/components/OpeningRow.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance, moveFocus } from '#lib/enhance.js';
  import { useOneSubmit } from '#lib/hooks/use-one-submit.svelte.js';
  import { missingFields } from '#lib/hooks/use-listed-tasks.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
  import { listedField } from '#lib/task-list-rows.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();

  const refusals = {
    empty: m['task-list.empty'],
    'too-large': m['task-list.too-large'],
    'too-many': m['task-list.too-many'],
    unreadable: m['task-list.unreadable'],
  };
  const refused = $derived(form?.refused && refusals[form.refused]());
  const shown = $derived(form?.shown);
  const added = $derived(form?.added);

  /** What came of adding, or of taking it back. */
  const status = $derived.by(() => {
    if (added) return m['task-list.added']({ count: added.taskIds.length });
    if (!form?.undone) return '';
    const { removed, kept } = form.undone;
    if (removed === 0 && kept === 0) return m['task-list.undone-before']();
    const stays = kept > 0 ? m['task-list.undone-kept']({ count: kept }) : '';
    return `${m['task-list.undone']({ count: removed })} ${stays}`.trim();
  });

  /** What to know of the rows before looking at each. */
  const unclear = $derived(
    shown?.rows.filter(
      ({ said, repeat, minutes }) =>
        (said.repeat !== undefined && repeat === '') ||
        (said.minutes !== undefined && minutes === ''),
    ).length ?? 0,
  );
  const filledIn = $derived(shown?.rows.some((row) => row.filledIn));
  /** The columns that aren't used: the named ones, then how many others. */
  const leftOut = $derived.by(() => {
    const { headings, others } = shown?.leftOut ?? { headings: [], others: 0 };
    return [
      headings.length > 0 && m['task-list.left-out']({ columns: headings.join(', ') }),
      others > 0 && m['task-list.left-out-count']({ count: others }),
    ].filter((text) => text !== false);
  });

  const missing = $derived(shown && form?.lines ? missingFields(shown.rows, form.lines) : []);
  /** The household has some of them now: also when this very form was sent twice. */
  const known = $derived(form?.problem === 'known');
  const none = $derived(form?.problem === 'none' ? m['catalogue.none']() : undefined);
  const firstPick = $derived(
    listedField.pick(shown?.rows.find(({ problem }) => !problem)?.line ?? 0),
  );

  /** The heading of the rows, once they are shown. */
  let check = $state<HTMLElement>();
  /** The list as it was sent, for an answer that couldn't read it. */
  let sent = $state('');
  // One at a time: a second answer would take the place of the first, with its undo.
  const once = useOneSubmit();
  /** Shows the rows, and moves the focus there, as the form's address does (UI-7). */
  const read = once(async ({ formData, formElement, update }) => {
    const list = formData.get('list');
    sent = typeof list === 'string' ? list : '';
    await update({ reset: false });
    moveFocus(formElement, check);
  });
  /** Keeps what is ticked and filled in. */
  const add = once(({ update }) => update({ reset: false }));
  const undo = once(({ update }) => update());
</script>

<svelte:head>
  <title>{m['task-list.page-title']({ household: data.household })}</title>
</svelte:head>

{#snippet listForm(list: string)}
  <!-- The address leads to the rows, where the page without scripts goes on. -->
  <form
    method="POST"
    action="?/read#check"
    enctype="multipart/form-data"
    use:enhance={read}
    class="flex flex-col gap-4 print:hidden"
  >
    <div class="flex flex-col gap-2">
      <Label for="list">{m['task-list.list']()}</Label>
      <textarea
        id="list"
        name="list"
        rows="8"
        autocomplete="off"
        value={list}
        aria-invalid={refused ? true : undefined}
        aria-describedby={refused ? 'list-problem' : undefined}
        class="w-full min-w-0 rounded-md border border-input bg-transparent px-2.5 py-2 text-base shadow-xs focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-hidden aria-invalid:border-destructive md:not-any-pointer-coarse:text-sm dark:bg-input/30"
      ></textarea>
      <FieldProblem id="list-problem" problem={refused} />
    </div>
    <div class="flex flex-col gap-2">
      <Label for="file">{m['task-list.file']()}</Label>
      <Input
        id="file"
        name="file"
        type="file"
        accept=".csv,.txt,.tsv,text/csv,text/plain,text/tab-separated-values"
        aria-describedby="file-hint"
      />
      <p id="file-hint" class="text-sm text-muted-foreground">
        {m['task-list.file-hint']()}
        {m['task-list.file-instead']()}
      </p>
    </div>
    <Button type="submit" variant={shown ? 'outline' : 'default'} class="wide-on-phone">
      {shown ? m['task-list.read-again']() : m['task-list.read']()}
    </Button>
  </form>
{/snippet}

<main class="page">
  <PageHeader
    title={m['task-list.title']()}
    trail={[sectionLink('tasks', params.household)]}
    {status}
  />

  {#if added}
    <Card>
      <p>{m['task-list.added-next']()}</p>
      <div class="flex flex-wrap gap-2">
        <Button href={resolve('/households/[household]/tasks', params)} class="wide-on-phone">
          {m['task-list.see']()}
        </Button>
        <form
          method="POST"
          action="?/undo"
          enctype="multipart/form-data"
          use:enhance={undo}
          class="contents"
        >
          {#each added.taskIds as id (id)}<input type="hidden" name="task" value={id} />{/each}
          <input type="hidden" name="list" value={added.list} />
          {#each added.areaIds as id (id)}<input type="hidden" name="area" value={id} />{/each}
          <Button type="submit" variant="outline" class="wide-on-phone">
            {m['task-list.undo']()}
          </Button>
        </form>
      </div>
    </Card>
  {:else if shown}
    <!-- Anew for every answer, as the rows can be other tasks, and so that a summary takes the focus. -->
    {#key form}
      <Card as="section" aria-labelledby="check">
        {#if none}
          <ErrorSummary
            heading={m['task-list.add-failed']()}
            message={none}
            fields={[{ id: firstPick, problem: none }]}
          />
        {:else if missing.length > 0}
          <ErrorSummary
            heading={m['task-list.add-failed']()}
            message={m['task-list.fields']()}
            fields={missing}
          />
        {:else if known}
          <ErrorSummary
            heading={m['task-list.known-title']()}
            message={m['task-list.known-since']()}
          />
        {/if}
        <h2 bind:this={check} id="check" tabindex="-1" class="scroll-mt-4 text-lg font-semibold">
          {m['task-list.check-title']()}
        </h2>
        <p>{known ? '' : m['task-list.nothing-yet']()} {m['task-list.check-intro']()}</p>
        {#if unclear > 0 && missing.length === 0}<p>
            {m['task-list.unclear']({ count: unclear })}
          </p>{/if}
        {#if filledIn}<p>{m['task-list.filled-in']()}</p>{/if}
        {#each leftOut as text (text)}<p class="wrap-anywhere">{text}</p>{/each}
        <!-- The server says what is missing, as a field of a task that isn't ticked needn't be right. -->
        <form
          method="POST"
          action="?/add"
          enctype="multipart/form-data"
          novalidate
          use:enhance={add}
          class="flex flex-col gap-4"
        >
          <input type="hidden" name="list" value={shown.list} />
          <ListedTasks
            rows={shown.rows}
            problems={missing}
            {none}
            labelledby="check"
            locale={data.locale}
          />
        </form>
      </Card>
      <Card>
        <ul class="rows">
          <OpeningRow text={m['task-list.change']()} heading={2}>
            <p>{m['task-list.change-hint']()}</p>
            {@render listForm(shown.list)}
          </OpeningRow>
        </ul>
      </Card>
    {/key}
  {:else}
    <Card>
      {#key form}
        {#if refused}
          <ErrorSummary
            heading={m['task-list.not-read']()}
            message={refused}
            fields={[{ id: 'list', problem: refused }]}
          />
        {/if}
      {/key}
      <p>{m['task-list.intro']()}</p>
      <p>{m['task-list.columns']()}</p>
      <pre class="overflow-x-auto rounded-md bg-muted p-3 text-sm whitespace-pre-wrap">{m[
          'task-list.example'
        ]()}</pre>
      {@render listForm(form?.list ?? sent)}
    </Card>
  {/if}
</main>
