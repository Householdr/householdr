<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import SetupContinue from '#lib/components/SetupContinue.svelte';
  import OpeningRow from '#lib/components/OpeningRow.svelte';
  import SetupStep from '#lib/components/SetupStep.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance } from '#lib/enhance.js';
  import { calendarDay, calendarDays, listOf, percentage } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { MemberShare, Role, TemporaryShareField } from '@householdr/application';
  import type { Constraint } from '@householdr/domain';
  import { sectionLink } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();

  /** A role in words. */
  const roles: Record<Role, () => string> = {
    head: m['household.head'],
    adult: m['household.adult'],
    child: m['household.child'],
  };

  /** Tasks by what a head set for a member on them, in words (ADR-0001 §3). */
  const limitWords: Record<Constraint, (inputs: { tasks: string }) => string> = {
    bound: m['shares.limits-bound'],
    excluded: m['shares.limits-excluded'],
    allowed: m['shares.limits-allowed'],
  };

  /** A share this week in words, and where it comes from (ADR-0001 §4). */
  const said = (share: MemberShare) => {
    // With the account's culture (ADR-0008 §6, clarification).
    const amount = percentage(share.percent, data.locale);
    if (share.temporaryThisWeek) return m['shares.temporary-this-week']({ share: amount });
    if (share.set !== null) return m['shares.set']({ share: amount });
    return share.role === 'child'
      ? m['shares.by-age']({ share: amount })
      : m['shares.default']({ share: amount });
  };

  /** The role of whoever looks, by which the page says who sees a share. */
  const role = $derived(data.shares.find(({ id }) => id === data.you)?.role);

  /** The member whose form came back, if it did. */
  const answered = $derived(form && 'member' in form ? form.member : undefined);
  const refused = $derived(form?.invalid ? answered : undefined);

  /** A temporary share's percent and days in words. */
  const temporaryWords = (planned: { percent: number; firstDay: string; lastDay: string }) => ({
    share: percentage(planned.percent, data.locale),
    days: calendarDays(planned.firstDay, planned.lastDay, data.locale),
  });

  /** The temporary share form that came back, if one did, and why. */
  const temporary = $derived(form?.temporary);
  const temporaryProblems: Record<TemporaryShareField, () => string> = {
    firstDay: () =>
      m['shares.invalid-first-day']({
        earliest: calendarDay(data.temporaryDays.earliest, data.locale),
        latest: calendarDay(data.temporaryDays.latest, data.locale),
      }),
    lastDay: () =>
      m['shares.invalid-last-day']({ latest: calendarDay(data.temporaryDays.latest, data.locale) }),
    percent: () => m['shares.invalid'](data.range),
  };
  const temporaryProblemOf = (member: string, field: TemporaryShareField) =>
    temporary?.member === member && temporary.invalid.includes(field)
      ? temporaryProblems[field]()
      : undefined;
  /** A temporary share field's own attributes for its problem, if the server refused it (UI-10). */
  const temporaryAttributes = (member: string, field: TemporaryShareField, hint?: string) => {
    const problem = temporaryProblemOf(member, field) !== undefined;
    const describedBy = [hint, problem ? `temporary-${member}-${field}-problem` : undefined];
    return {
      'aria-invalid': problem || undefined,
      'aria-describedby': describedBy.filter(Boolean).join(' ') || undefined,
    };
  };
  const nameOf = (member: string) => data.shares.find(({ id }) => id === member)?.name ?? '';

  /** What the status says after a change was saved. */
  const status = $derived.by(() => {
    if (form?.saved) return m['shares.saved']({ name: form.saved.name });
    if (form?.added) return m['shares.added-temporary']({ name: form.added.name });
    if (form?.removed) return m['shares.removed-temporary']({ name: form.removed.name });
    return '';
  });
</script>

<svelte:head>
  <title>{m['shares.page-title']()}</title>
</svelte:head>

<main class="page">
  {#if data.setup}
    <SetupStep step={6} tasks={data.setup.tasks} household={params.household} />
  {/if}
  <PageHeader
    title={m['shares.title']()}
    trail={data.setup ? [] : [sectionLink('household', params.household)]}
  />
  <Card>
    <p>{m['shares.intro']()}</p>
    <!-- Shares can reveal illness or disability, so nobody else sees them (ADR-0018 §4). -->
    <p class="text-sm text-muted-foreground">
      {#if role === 'head'}
        <!-- Also while a head's powers wait for two factors (ADR-0037 §1). -->
        {m['shares.private-heads']()}
      {:else if role === 'child'}
        <!-- Their guardians see it too (ADR-0012 §3). -->
        {m['shares.private-child']()}
      {:else}
        {m['shares.private']()}
      {/if}
    </p>

    <!-- A new summary for every attempt, so it takes the focus again. -->
    {#key form}
      {#if form?.conflict}
        <ErrorSummary
          heading={m['shares.failed']()}
          message={m['shares.conflict']({
            name: form.conflict.name,
            share: percentage(form.conflict.percent, data.locale),
          })}
        />
      {:else if refused}
        <ErrorSummary
          heading={m['shares.failed']()}
          message={m['shares.check']()}
          fields={[{ id: `share-${refused}`, problem: m['shares.invalid'](data.range) }]}
        />
      {:else if temporary?.overlapping}
        <ErrorSummary
          heading={m['shares.failed']()}
          message={m['shares.overlap']({
            name: nameOf(temporary.member),
            ...temporaryWords(temporary.overlapping),
          })}
          fields={[
            {
              id: `temporary-${temporary.member}-firstDay`,
              problem: m['shares.overlap-days']({
                days: temporaryWords(temporary.overlapping).days,
              }),
            },
          ]}
        />
      {:else if temporary && temporary.invalid.length > 0}
        {@const member = temporary.member}
        <ErrorSummary
          heading={m['shares.failed']()}
          message={m['shares.check-temporary']()}
          fields={temporary.invalid.map((field) => ({
            id: `temporary-${member}-${field}`,
            problem: temporaryProblems[field](),
          }))}
        />
      {/if}
    {/key}

    <p role="status" class="wrap-break-word empty:hidden">{status}</p>

    {#if data.mayChange}
      <p id="share-hint" class="text-sm text-muted-foreground">
        {m['shares.hint']({ min: data.range.min, max: data.range.max })}
      </p>
    {/if}

    <ul aria-label={m['shares.title']()} class="rows">
      {#each data.shares as loaded (loaded.id)}
        <!-- After a conflict, the share as it is now, which the form saves from (ADR-0019 §5). -->
        {@const share = form?.conflict?.id === loaded.id ? form.conflict : loaded}
        {@const here = answered === share.id}
        {@const invalid = refused === share.id}
        <li class="flex flex-col gap-3 p-4">
          <div class="flex flex-col gap-1">
            <span class="font-medium wrap-break-word">
              {share.id === data.you ? m['household.you']({ name: share.name }) : share.name}
            </span>
            <span class="text-sm text-muted-foreground">{roles[share.role]()}</span>
            <span>{said(share)}</span>
          </div>

          {#if data.mayChange}
            <form method="POST" action="?/change" use:enhance class="flex flex-col gap-3">
              <input type="hidden" name="member" value={share.id} />
              <input type="hidden" name="version" value={share.version} />
              <div class="flex flex-col gap-2">
                <Label for="share-{share.id}">{m['shares.field']({ name: share.name })}</Label>
                <Input
                  id="share-{share.id}"
                  name="percent"
                  type="number"
                  inputmode="numeric"
                  min={data.range.min}
                  max={data.range.max}
                  step={1}
                  required
                  class="w-28!"
                  value={here && form ? form.entered : (share.set ?? '')}
                  aria-invalid={invalid || undefined}
                  aria-describedby={invalid ? `share-hint share-${share.id}-problem` : 'share-hint'}
                />
                <FieldProblem
                  id="share-{share.id}-problem"
                  problem={invalid ? m['shares.invalid'](data.range) : undefined}
                />
              </div>
              <div class="flex flex-wrap gap-2">
                <Button type="submit">{m['shares.save']({ name: share.name })}</Button>
                {#if share.set !== null}
                  <Button type="submit" name="use" value="default" variant="outline" formnovalidate>
                    {m['shares.use-default']({ name: share.name })}
                  </Button>
                {/if}
              </div>
            </form>
          {/if}

          {#if share.temporary.length > 0}
            <ul
              aria-label={m['shares.temporary-list']({ name: share.name })}
              class="flex flex-col gap-2"
            >
              {#each share.temporary as planned (planned.id)}
                {@const words = temporaryWords(planned)}
                <li class="flex flex-wrap items-center justify-between gap-2">
                  <span>{m['shares.temporary']({ ...words })}</span>
                  {#if data.mayChange}
                    <form method="POST" action="?/removeTemporary" use:enhance>
                      <input type="hidden" name="id" value={planned.id} />
                      <Button type="submit" variant="outline">
                        {m['shares.remove-temporary']({ name: share.name, ...words })}
                      </Button>
                    </form>
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}

          <!-- The reader's own and their children's only (ADR-0039 §1). -->
          {#if loaded.limits.length > 0}
            <div class="flex flex-col gap-1">
              <p id="limits-{share.id}" class="text-sm text-muted-foreground">
                {m['shares.limits']({ name: share.name })}
              </p>
              <ul aria-labelledby="limits-{share.id}" class="flex flex-col gap-1">
                {#each loaded.limits as { constraint, tasks } (constraint)}
                  <li class="wrap-break-word">
                    {limitWords[constraint]({ tasks: listOf(tasks, data.locale) })}
                  </li>
                {/each}
              </ul>
            </div>
          {/if}

          {#if data.mayChange}
            {@const kept = temporary?.member === share.id ? temporary.values : undefined}
            {@const prefix = `temporary-${share.id}`}
            <ul class="rows border-t">
              <OpeningRow
                text={m['shares.add-temporary']({ name: share.name })}
                open={kept !== undefined}
              >
                <form method="POST" action="?/addTemporary" use:enhance class="flex flex-col gap-3">
                  <input type="hidden" name="member" value={share.id} />
                  <p id="{prefix}-hint" class="text-sm text-muted-foreground">
                    {m['shares.temporary-hint']()}
                  </p>
                  <div class="flex flex-wrap gap-3">
                    <div class="flex min-w-0 flex-col gap-2">
                      <Label for="{prefix}-firstDay">{m['shares.first-day']()}</Label>
                      <Input
                        id="{prefix}-firstDay"
                        name="firstDay"
                        type="date"
                        required
                        min={data.temporaryDays.earliest}
                        max={data.temporaryDays.latest}
                        value={kept?.firstDay ?? ''}
                        {...temporaryAttributes(share.id, 'firstDay', `${prefix}-hint`)}
                      />
                      <FieldProblem
                        id="{prefix}-firstDay-problem"
                        problem={temporaryProblemOf(share.id, 'firstDay')}
                      />
                    </div>
                    <div class="flex min-w-0 flex-col gap-2">
                      <Label for="{prefix}-lastDay">{m['shares.last-day']()}</Label>
                      <Input
                        id="{prefix}-lastDay"
                        name="lastDay"
                        type="date"
                        required
                        min={data.temporaryDays.earliest}
                        max={data.temporaryDays.latest}
                        value={kept?.lastDay ?? ''}
                        {...temporaryAttributes(share.id, 'lastDay', `${prefix}-hint`)}
                      />
                      <FieldProblem
                        id="{prefix}-lastDay-problem"
                        problem={temporaryProblemOf(share.id, 'lastDay')}
                      />
                    </div>
                  </div>
                  <div class="flex flex-col gap-2">
                    <Label for="{prefix}-percent">{m['shares.temporary-field']()}</Label>
                    <Input
                      id="{prefix}-percent"
                      name="percent"
                      type="number"
                      inputmode="numeric"
                      min={data.range.min}
                      max={data.range.max}
                      step={1}
                      required
                      class="w-28!"
                      value={kept?.percent ?? ''}
                      {...temporaryAttributes(share.id, 'percent', 'share-hint')}
                    />
                    <FieldProblem
                      id="{prefix}-percent-problem"
                      problem={temporaryProblemOf(share.id, 'percent')}
                    />
                  </div>
                  <Button type="submit" class="self-start">
                    {m['shares.add-temporary-button']({ name: share.name })}
                  </Button>
                </form>
              </OpeningRow>
            </ul>
          {/if}
        </li>
      {/each}
    </ul>
  </Card>

  <!-- Step 6 is about who does which task too, which each task's page sets (ADR-0007 §2). -->
  {#if data.setup}
    <p>{m['setup.constraints']()}</p>
    <a
      href={resolve('/households/[household]/tasks', params)}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['setup.tasks']()}
    </a>
    <p>{m['setup.optional']()}</p>
    <SetupContinue step={6} household={params.household} />
  {/if}

  {#if data.setup}
    <a
      href={resolve('/households/[household]', params)}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['settings.back']()}
    </a>
  {/if}
</main>
