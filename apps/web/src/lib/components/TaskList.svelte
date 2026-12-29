<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '#lib/components/Icon.svelte';
  import OpeningRow from '#lib/components/OpeningRow.svelte';
  import Row from '#lib/components/Row.svelte';
  import caretRight from '#lib/icons/caret-right.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { TaskGroup } from '#lib/task-rows.js';

  /**
   * The household's tasks, or its one-off tasks (ADR-0049 §4): a table in a wide window, and rows of
   * two lines in a narrow one, where a group's name is a heading. The whole row leads to the task's
   * page. Once the reader can't change one of them, it is a list, in which that one opens in place
   * with its `details`, as no row of a table can. `when` is the name of that column. What isn't `shown`
   * is left out, and changes nothing about how the rest is laid out.
   */
  let {
    title,
    groups,
    shown,
    when,
    details,
  }: {
    title: string;
    groups: readonly TaskGroup[];
    shown: (id: string) => boolean;
    when: string;
    /** What a task's row doesn't say yet, by the task's id. */
    details: Snippet<[string]>;
  } = $props();

  const listed = $derived(
    groups.flatMap((group) => {
      const rows = group.rows.filter(({ id }) => shown(id));
      return rows.length > 0 ? [{ ...group, rows }] : [];
    }),
  );
  const linked = $derived(groups.every(({ rows }) => rows.every(({ href }) => href)));
  const asksDue = $derived(groups.some(({ rows }) => rows.some(({ due }) => due)));
  /** The columns of a wide table, the same in each of its rows. */
  const columns = $derived(
    asksDue
      ? '@2xl:grid-cols-[minmax(0,1fr)_11rem_6rem_8rem]'
      : '@2xl:grid-cols-[minmax(0,1fr)_16rem_6rem]',
  );
  const uid = $props.id();
</script>

{#if linked}
  <!-- Its parts have their roles written out: Safari forgets that a table is one once its rows are
       laid out in another way. -->
  <div class="@container">
    <!-- svelte-ignore a11y_no_redundant_roles -->
    <table role="table" aria-label={title} class="block">
      <thead role="rowgroup" class="sr-only @2xl:not-sr-only @2xl:block">
        <tr
          role="row"
          class={['gap-x-4 pe-8 pb-2 text-sm text-muted-foreground @2xl:grid', columns]}
        >
          <th scope="col" role="columnheader" class="text-start font-medium">
            {m['tasks.name']()}
          </th>
          <th scope="col" role="columnheader" class="text-start font-medium">{when}</th>
          <th scope="col" role="columnheader" class="text-start font-medium">
            {m['tasks.how-long']()}
          </th>
          {#if asksDue}
            <th scope="col" role="columnheader" class="text-start font-medium">
              {m['tasks.how-due']()}
            </th>
          {/if}
        </tr>
      </thead>
      {#each listed as group (group.id)}
        <tbody
          role="rowgroup"
          aria-labelledby={group.name ? `${uid}-${group.id}` : undefined}
          class="block divide-y not-last:pb-4"
        >
          {#if group.name}
            <tr role="row" class="block border-b-0!">
              <!-- No `<th>`, which can't have a heading in it. -->
              <td role="cell" colspan={asksDue ? 4 : 3} class="block pt-2 pb-1">
                <h2 id="{uid}-{group.id}" class="font-semibold">{group.name}</h2>
              </td>
            </tr>
          {/if}
          {#each group.rows as row (row.id)}
            <tr
              role="row"
              class={[
                'group/row relative flex min-h-14 flex-wrap content-center items-center gap-x-1 py-2 pe-8 @2xl:grid @2xl:gap-x-4',
                columns,
              ]}
            >
              <th scope="row" role="rowheader" class="basis-full text-start font-normal">
                <!-- As large as the row. -->
                <a
                  href={row.href}
                  class="text-card-foreground group-hover/row:underline after:absolute after:inset-0 after:rounded-md"
                >
                  {row.name}
                </a>
                <Icon
                  path={caretRight}
                  class="absolute end-0 top-1/2 size-4 -translate-y-1/2 text-muted-foreground rtl:-scale-x-100"
                />
              </th>
              <td role="cell" class="text-sm text-muted-foreground">{row.when}</td>
              <td role="cell" class="text-sm text-muted-foreground">
                <span aria-hidden="true" class="@2xl:hidden">·</span>
                {row.howLong}
              </td>
              {#if asksDue}
                <td
                  role="cell"
                  class={['basis-full', row.due ? 'pt-1 @2xl:pt-0' : 'hidden @2xl:block']}
                >
                  {#if row.due}
                    <span
                      class="inline-block rounded-md bg-accent px-2 py-0.5 text-sm text-accent-foreground"
                    >
                      {row.due}
                    </span>
                  {/if}
                </td>
              {/if}
            </tr>
          {/each}
        </tbody>
      {/each}
    </table>
  </div>
{:else}
  <div class="flex flex-col gap-4">
    {#each listed as group (group.id)}
      <div class="flex flex-col gap-1">
        {#if group.name}
          <h2 id="{uid}-{group.id}" class="font-semibold">{group.name}</h2>
        {/if}
        <ul
          class="rows"
          aria-label={group.name ? undefined : title}
          aria-labelledby={group.name ? `${uid}-${group.id}` : undefined}
        >
          {#each group.rows as row (row.id)}
            {@const detail = [row.when, row.howLong, row.due].filter(Boolean).join(' · ')}
            {#if row.href}
              <Row text={row.name} {detail} href={row.href} />
            {:else if !row.more}
              <Row text={row.name} {detail} />
            {:else}
              <OpeningRow text={row.name} {detail}>{@render details(row.id)}</OpeningRow>
            {/if}
          {/each}
        </ul>
      </div>
    {/each}
  </div>
{/if}
