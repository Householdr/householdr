<script lang="ts">
  import { resolve } from '$app/paths';
  import CantToday from '#lib/components/CantToday.svelte';
  import DaysAway from '#lib/components/DaysAway.svelte';
  import { calendarDays, listOf } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();

  /** The fields the server refused for `owner`'s days (CODE-13). */
  const refusedFor = (owner: string) => (form?.member === owner ? (form.invalid ?? []) : []);

  /** What was entered for `owner`'s days when it was refused (UI-10). */
  const valuesOf = (owner: string) => (form?.member === owner && form.invalid ? form : undefined);

  /** What the last change did to `owner`'s days, for their status message (UI-12). */
  const statusOf = (owner: string) => {
    if (form?.member !== owner) return '';
    if (form.done === 'added') return m['availability.added']();
    if (form.done === 'removed') return m['availability.removed']();
    if (form.done === 'already-removed') return m['availability.already-removed']();
    if (form.done === 'unavailable') return m['availability.unavailable']();
    if (form.done === 'available') {
      return form.today.length > 0
        ? m['availability.available-today']({ tasks: listOf(form.today, data.locale) })
        : m['availability.available']();
    }
    if (form.done === 'already-available') return m['availability.already-available']();
    return '';
  };

  /** Whether the last form changed days away, whose status then says what that leaves as it is. */
  const changed = $derived(form?.done === 'added' || form?.done === 'removed');

  /** What `form` says of the plan already made, whose days they were (ADR-0005 §2). */
  const stays = $derived.by(() => {
    if (!form || !('stays' in form) || !form.stays || form.stays.length === 0) return '';
    const tasks = listOf(form.stays, data.locale);
    const name = data.members.find(({ id }) => id === form.member)?.name;
    return form.member === data.you || name === undefined
      ? m['availability.stays-yours']({ tasks })
      : m['availability.stays-theirs']({ name, tasks });
  });

  /**
   * What someone alone has planned, by first day: their own dates, and those of the household from
   * when there were others, which count the same (ADR-0036 §2).
   */
  const own = $derived(data.members.find(({ id }) => id === data.you));
  const timeAway = $derived(
    [
      ...(own?.absences ?? []),
      ...data.household.periods.map((days) => ({
        ...days,
        removal: data.household.mayManage ? { remove: '?/removeAway', removing: 'period' } : null,
      })),
    ].toSorted((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
  );
</script>

<svelte:head>
  <title>
    {data.alone ? m['availability.page-title-alone']() : m['availability.page-title']()}
  </title>
</svelte:head>

{#snippet toPlan()}
  <a
    href={resolve('/households/[household]/plan', params)}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['availability.see-plan']()}
  </a>
{/snippet}

<!-- For heads, whose draft they can make again (ADR-0006 §2). -->
{#snippet draftsBefore()}
  {#each data.draftsBefore as week (week.from)}
    {@const days = calendarDays(week.from, week.to, data.locale)}
    <p>
      {data.alone
        ? m['availability.draft-before-alone']({ days })
        : m['availability.draft-before']({ days })}
    </p>
  {/each}
{/snippet}

<!-- What a change leaves as it is: the plan already made, and a draft until it is made again. -->
{#snippet aftermath()}
  {#if changed}
    {@const planned = form && 'planned' in form && form.planned}
    {#if planned}
      <p>{m['availability.plan-stays']()}</p>
      {#if stays}
        <p>{stays}</p>
      {/if}
    {/if}
    {@render draftsBefore()}
    {#if planned || data.draftsBefore.length > 0}
      {@render toPlan()}
    {/if}
  {/if}
{/snippet}

<main class="mx-auto flex w-full max-w-lg flex-col gap-8 px-4 py-12">
  <div class="flex flex-col gap-2">
    <h1 class="text-2xl font-semibold">
      {data.alone ? m['availability.title-alone']() : m['availability.title']()}
    </h1>
    <p>{data.alone ? m['availability.intro-alone']() : m['availability.intro']()}</p>
    {#if data.draftsBefore.length > 0 && !changed}
      {@render draftsBefore()}
      {@render toPlan()}
    {/if}
  </div>

  {#if data.alone}
    <!-- New dates are their own, so that they are only theirs once someone joins (ADR-0036 §2). -->
    <section aria-labelledby="away-{data.you}" class="flex flex-col gap-4">
      <DaysAway
        owner={data.you}
        heading={m['availability.planned-alone']()}
        periods={timeAway}
        mayManage={own?.mayManage ?? false}
        actions={{
          add: '?/add',
          remove: '?/remove',
          removing: 'absence',
          legend: m['availability.plan'](),
          none: m['availability.none'](),
        }}
        refused={refusedFor(data.you)}
        status={statusOf(data.you) || statusOf('household')}
        {aftermath}
        values={valuesOf(data.you)}
        plannable={data.plannable}
        attempt={form}
        locale={data.locale}
      />
    </section>
  {:else}
    <!-- When everyone is away together (ADR-0005 §5), which only heads mark. -->
    <section aria-labelledby="away-household" class="flex flex-col gap-4">
      <DaysAway
        owner="household"
        heading={m['availability.household']()}
        intro={m['availability.household-intro']()}
        periods={data.household.periods}
        mayManage={data.household.mayManage}
        actions={{
          add: '?/addAway',
          remove: '?/removeAway',
          removing: 'period',
          legend: m['availability.household-plan'](),
          none: m['availability.household-none'](),
        }}
        refused={refusedFor('household')}
        status={statusOf('household')}
        {aftermath}
        values={valuesOf('household')}
        plannable={data.plannable}
        attempt={form}
        locale={data.locale}
      />
    </section>

    {#each data.members as member (member.id)}
      <section aria-labelledby="away-{member.id}" class="flex flex-col gap-4">
        <DaysAway
          owner={member.id}
          heading={member.id === data.you ? m['household.you']({ name: member.name }) : member.name}
          periods={member.absences}
          mayManage={member.mayManage}
          actions={{
            add: '?/add',
            remove: '?/remove',
            removing: 'absence',
            legend: m['availability.plan'](),
            none: m['availability.none'](),
          }}
          refused={refusedFor(member.id)}
          status={statusOf(member.id)}
          {aftermath}
          values={valuesOf(member.id)}
          plannable={data.plannable}
          attempt={form}
          locale={data.locale}
        >
          {#if member.usuallyAway.length > 0}
            <p class="wrap-break-word">
              {m['availability.usually-away']({
                days: listOf(
                  member.usuallyAway.map(({ from, to }) => calendarDays(from, to, data.locale)),
                  data.locale,
                ),
              })}
            </p>
          {/if}
          {#if member.mayManage}
            <a
              href={resolve('/households/[household]/availability/[member]', {
                ...params,
                member: member.id,
              })}
              class="flex min-h-11 items-center self-start underline underline-offset-4"
            >
              {member.id === data.you
                ? m['pattern.title-you']()
                : m['pattern.title']({ name: member.name })}
            </a>
          {/if}
          <CantToday
            owner={member.id}
            name={member.name}
            self={member.id === data.you}
            until={member.unavailableUntil}
            mayManage={member.mayManage}
            days={data.unavailableDays}
            refused={form?.member === member.id && 'unavailableDay' in form}
            locale={data.locale}
          />
        </DaysAway>
      </section>
    {/each}
  {/if}

  <a
    href={resolve('/households/[household]', params)}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['settings.back']()}
  </a>
</main>
