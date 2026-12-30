<script lang="ts">
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { NativeSelect, NativeSelectOption } from '#lib/components/ui/native-select/index.js';
  import { pickProblemId, rowNote, useListedTasks } from '#lib/hooks/use-listed-tasks.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { listedField, type ListedRow } from '#lib/task-list-rows.js';
  import { taskDuration } from '@householdr/domain';

  /**
   * The tasks of a list to check, in the form that adds them (ADR-0051 §1): a table with for each a tick,
   * its name, how often and the minutes. In a narrow table a row's cells are below each other, each with
   * its column's name. `problems` are the fields to fill in, and `none` that nothing was ticked.
   */
  let {
    rows,
    problems,
    none,
    labelledby,
    locale,
  }: {
    rows: readonly ListedRow[];
    problems: readonly { id: string; problem: string }[];
    none: string | undefined;
    /** The id of the heading above it. */
    labelledby: string;
    /** The locale values are written in: the page's language, the account's conventions (ADR-0008 §6). */
    locale: string;
  } = $props();

  const listed = useListedTasks(
    () => rows,
    () => locale,
  );
  const first = $derived(rows.find(({ problem }) => !problem)?.line);
  const problemOf = (id: string) => problems.find((each) => each.id === id)?.problem;
  /** The ids of what describes a field: what the list says there, and why it has to be filled in. */
  const describedBy = (id: string, said: string | undefined) =>
    [said && `${id}-said`, problemOf(id) && `${id}-problem`].filter(Boolean).join(' ') || undefined;
</script>

<!-- A cell's column, seen only where the row of them isn't: the field has it as its name anyway. -->
{#snippet column(name: string)}
  <span aria-hidden="true" class="mb-1 block text-muted-foreground @2xl:hidden">{name}</span>
{/snippet}

{#snippet below(id: string, said: string | undefined)}
  {#if said}
    <p id="{id}-said" class="mt-1 wrap-anywhere">
      {m['task-list.said']({ words: said })}
    </p>
  {/if}
  <FieldProblem id="{id}-problem" problem={problemOf(id)} />
{/snippet}

<FieldProblem id={pickProblemId} problem={none} />
<!-- Its parts have their roles written out: Safari forgets that a table is one once its rows are laid out
     in another way, as they are where it is narrow. -->
<div class="@container">
  <!-- svelte-ignore a11y_no_redundant_roles -->
  <table role="table" aria-labelledby={labelledby} class="block w-full @2xl:table">
    <thead role="rowgroup" class="sr-only @2xl:not-sr-only @2xl:table-header-group">
      <tr role="row" class="text-start text-sm text-muted-foreground">
        <th scope="col" role="columnheader" class="px-2 pb-2 text-start font-medium">
          {m['catalogue.column-add']()}
        </th>
        <th scope="col" role="columnheader" class="pb-2 text-start font-medium">
          {m['catalogue.column-task']()}
        </th>
        <th
          id="column-repeat"
          scope="col"
          role="columnheader"
          class="w-60 pb-2 text-start font-medium"
        >
          {m['tasks.how-often']()}
        </th>
        <th
          id="column-minutes"
          scope="col"
          role="columnheader"
          class="w-28 pb-2 text-start font-medium"
        >
          {m['task-list.minutes']()}
        </th>
      </tr>
    </thead>
    <tbody role="rowgroup" class="block @2xl:table-row-group">
      {#each rows as row (row.line)}
        {@const pick = listedField.pick(row.line)}
        {@const repeat = listedField.repeat(row.line)}
        {@const minutes = listedField.minutes(row.line)}
        {@const note = rowNote(row)}
        <!-- svelte-ignore a11y_no_redundant_roles -->
        <tr
          role="row"
          class="flex flex-col gap-x-2 border-t py-3 @min-[14rem]:grid @min-[14rem]:grid-cols-[2.75rem_1fr] @xs:grid-cols-[2.75rem_1fr_5.5rem] @2xl:table-row"
        >
          <td role="cell" class="align-top @2xl:py-3">
            {#if !row.problem}
              <label for={pick} class="flex size-11 items-center justify-center">
                <input
                  id={pick}
                  type="checkbox"
                  name="pick"
                  value={row.line}
                  bind:checked={
                    () => listed.ticked(row.line),
                    (on) => {
                      listed.tick(row.line, on);
                    }
                  }
                  aria-labelledby="{pick}-name"
                  aria-describedby={[none && row.line === first && pickProblemId, `${pick}-about`]
                    .filter(Boolean)
                    .join(' ')}
                  class="size-5 shrink-0 accent-primary"
                />
              </label>
              {#if row.known === 'household'}
                <input type="hidden" name="seen" value={row.line} />
              {/if}
            {/if}
          </td>
          <th
            scope="row"
            role="rowheader"
            class="text-start align-top font-normal @xs:col-span-2 @2xl:py-3 @2xl:pe-4"
          >
            <svelte:element
              this={row.problem ? 'span' : 'label'}
              for={row.problem ? undefined : pick}
              class="-mb-1 flex min-h-11 items-center font-medium"
            >
              <!-- As plain text, which the list's writer chose, in its own direction. -->
              <bdi id="{pick}-name" class="min-w-0 wrap-anywhere">
                {row.name || m['task-list.no-name']()}
              </bdi>
            </svelte:element>
            <span id="{pick}-about" class="flex flex-col text-sm wrap-anywhere">
              {#if row.area}
                <span class="text-muted-foreground">
                  {m['task-list.area']({ area: row.area })}
                </span>
              {/if}
              {#if note}<span>{note}</span>{/if}
            </span>
          </th>
          <td
            role="cell"
            class={[
              'pt-2 align-top text-sm @min-[14rem]:col-start-2 @xs:col-span-2 @xs:col-start-1 @2xl:py-3 @2xl:pe-4',
              row.problem && 'hidden @2xl:table-cell',
            ]}
          >
            {#if !row.problem}
              {@render column(m['tasks.how-often']())}
              <NativeSelect
                id={repeat}
                name={repeat}
                value={row.repeat}
                choose={m['form.choose']()}
                aria-labelledby="column-repeat {pick}-name"
                aria-invalid={problemOf(repeat) ? true : undefined}
                aria-describedby={describedBy(repeat, row.said.repeat)}
                class="max-w-72!"
              >
                {#each listed.repeats(row) as { value, text } (value)}
                  <NativeSelectOption {value}>{text}</NativeSelectOption>
                {/each}
              </NativeSelect>
              {@render below(repeat, row.said.repeat)}
            {/if}
          </td>
          <td
            role="cell"
            class={[
              'pt-2 align-top text-sm @min-[14rem]:col-start-2 @xs:col-start-3 @2xl:py-3',
              row.problem && 'hidden @2xl:table-cell',
            ]}
          >
            {#if !row.problem}
              {@render column(m['task-list.minutes']())}
              <Input
                id={minutes}
                name={minutes}
                type="number"
                inputmode="numeric"
                min={taskDuration.min}
                max={taskDuration.max}
                step={1}
                value={row.minutes}
                class="w-24! max-w-full!"
                aria-labelledby="column-minutes {pick}-name"
                aria-invalid={problemOf(minutes) ? true : undefined}
                aria-describedby={describedBy(minutes, row.said.minutes)}
              />
              {@render below(minutes, row.said.minutes)}
            {/if}
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
</div>
<div class="flex flex-col gap-2">
  <p class="text-sm empty:hidden">{listed.count}</p>
  <Button type="submit" class="wide-on-phone">{m['task-list.add']()}</Button>
</div>
