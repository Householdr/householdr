<script lang="ts">
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { NativeSelect, NativeSelectOption } from '#lib/components/ui/native-select/index.js';
  import { useScheduleEditor } from '#lib/hooks/use-schedule-editor.svelte.js';
  import { monthName, weekdayName } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import { whichWords } from '#lib/schedule-words.js';
  import { ruleField, ruleKinds, type ScheduleValues } from '#lib/task-schedule.js';
  import type { ResolvedPathname } from '$app/types';
  import type { TaskField } from '@householdr/application';
  import { advancedSchedule, weekdays, weekdaysOfMonth } from '@householdr/domain';

  /**
   * The advanced schedule editor (ADR-0004 §3, clarifications): up to five rules, each of a kind
   * with its own fields and first time, and the extra dates and dates to leave out, showing
   * `values`, with the schedule in words below. Its buttons add or remove a row by sending the
   * form to `action` without saving, so it works without scripts (CODE-10); each leads back to
   * where the change was. Hidden and disabled while it doesn't `apply`, so it is neither checked
   * nor sent.
   */
  let {
    values,
    apply,
    invalid,
    problems,
    today,
    starts,
    dates,
    action,
    locale,
    fileHref,
  }: {
    values: ScheduleValues;
    apply: boolean;
    invalid: readonly TaskField[];
    problems: Record<TaskField, () => string>;
    /** `YYYY-MM-DD`: a new rule's first time; empty to leave it to give. */
    today: string;
    starts: { earliest: string; latest: string };
    dates: { earliest: string; latest: string };
    action: string;
    locale: string;
    /** Where the dates can be taken from a calendar file instead, if they can (ADR-0042 §1). */
    fileHref?: ResolvedPathname | undefined;
  } = $props();

  const editor = useScheduleEditor(
    () => values,
    () => locale,
  );
  let rulesSet = $state<HTMLFieldSetElement | null>(null);
  $effect(() => (rulesSet ? editor.resetWith(rulesSet) : undefined));

  const kindWords: Record<(typeof ruleKinds)[number], () => string> = {
    weeks: m['schedule.kind-weeks'],
    months: m['schedule.kind-months'],
    'weekdays-of-month': m['schedule.kind-weekdays-of-month'],
    year: m['schedule.kind-year'],
  };

  const problemOf = (field: TaskField) => (invalid.includes(field) ? problems[field]() : undefined);

  /** A group's description: its hint, and its problem if the server refused it (UI-10). */
  const describedBy = (field: TaskField) =>
    [`${field}-hint`, invalid.includes(field) ? `${field}-problem` : ''].filter(Boolean).join(' ');

  /** The kind of a rule as its form shows it, for the server's choice when scripts don't run. */
  const kindOf = (index: number) => values.rules[index]?.kind;

  /** The first and the last day of a rule's part of the year, with the words of their fields. */
  const seasonEnds = [
    {
      day: 'seasonFromDay',
      month: 'seasonFromMonth',
      dayLabel: m['schedule.season-from-day'],
      monthLabel: m['schedule.season-from-month'],
    },
    {
      day: 'seasonToDay',
      month: 'seasonToMonth',
      dayLabel: m['schedule.season-to-day'],
      monthLabel: m['schedule.season-to-month'],
    },
  ] as const;
  const months = Array.from({ length: 12 }, (_, i) => i + 1);

  /** The two lists of dates, with the words of their fields. */
  const dateLists = [
    {
      field: 'extraDates',
      row: 'extra',
      legend: m['schedule.extra-dates'],
      hint: m['schedule.extra-dates-hint'],
      label: m['schedule.extra-date'],
      remove: m['schedule.remove-extra'],
      add: m['schedule.add-extra'],
    },
    {
      field: 'exceptionDates',
      row: 'exception',
      legend: m['schedule.exception-dates'],
      hint: m['schedule.exception-dates-hint'],
      label: m['schedule.exception-date'],
      remove: m['schedule.remove-exception'],
      add: m['schedule.add-exception'],
    },
  ] as const;
</script>

{#if apply && fileHref}
  <div class="flex flex-col">
    <a
      href={fileHref}
      aria-describedby="file-link-hint"
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['dates-file.link']()}
    </a>
    <p id="file-link-hint" class="text-sm text-muted-foreground">{m['dates-file.link-hint']()}</p>
  </div>
{/if}
<!-- Every change to a field says the schedule in words again. -->
<fieldset
  bind:this={rulesSet}
  class="flex min-w-0 flex-col gap-4"
  hidden={!apply}
  disabled={!apply}
  aria-describedby={describedBy('rules')}
  oninput={editor.follow}
  onchange={editor.follow}
>
  <legend class="mb-1 text-sm font-medium">{m['schedule.rules']()}</legend>
  <p id="rules-hint" class="text-sm text-muted-foreground">{m['schedule.rules-hint']()}</p>
  {#each values.rules as rule, i (i)}
    {@const number = i + 1}
    <fieldset class="flex min-w-0 flex-col gap-3 rounded-lg border p-4">
      <legend class="px-1 text-sm font-medium">{m['schedule.rule']({ number })}</legend>
      <div class="flex flex-col gap-2">
        <!-- The summary's link to the rules leads to the first one. -->
        <Label for={i === 0 ? 'rules' : ruleField(i, 'kind')}>{m['schedule.kind']()}</Label>
        <NativeSelect
          id={i === 0 ? 'rules' : ruleField(i, 'kind')}
          name={ruleField(i, 'kind')}
          value={kindOf(i)}
          onchange={editor.chooseKind(i)}
          aria-invalid={invalid.includes('rules') || undefined}
        >
          {#each ruleKinds as kind (kind)}
            <NativeSelectOption value={kind}>{kindWords[kind]()}</NativeSelectOption>
          {/each}
        </NativeSelect>
      </div>
      {#if editor.applies(i, 'weeks', 'months', 'weekdays-of-month')}
        <div class="flex flex-col gap-2">
          <Label for={ruleField(i, 'every')}>{m['schedule.every']()}</Label>
          <Input
            id={ruleField(i, 'every')}
            name={ruleField(i, 'every')}
            type="number"
            inputmode="numeric"
            min={1}
            step={1}
            class="w-24!"
            value={rule.every}
          />
        </div>
      {/if}
      {#if editor.applies(i, 'weeks')}
        <fieldset class="flex min-w-0 flex-col gap-1">
          <legend class="mb-1 text-sm font-medium">{m['schedule.days']()}</legend>
          <div class="flex flex-wrap gap-x-4">
            {#each weekdays as day (day)}
              <label class="flex min-h-11 items-center gap-3">
                <input
                  type="checkbox"
                  name={ruleField(i, 'days')}
                  value={String(day)}
                  checked={rule.days.includes(String(day))}
                  class="size-5 shrink-0 accent-primary"
                />
                {weekdayName(day, locale)}
              </label>
            {/each}
          </div>
        </fieldset>
      {/if}
      {#if editor.applies(i, 'weekdays-of-month')}
        <fieldset class="flex min-w-0 flex-col gap-1">
          <legend class="mb-1 text-sm font-medium">{m['schedule.which']()}</legend>
          <div class="flex flex-wrap gap-x-4">
            {#each weekdaysOfMonth as which (which)}
              <label class="flex min-h-11 items-center gap-3">
                <input
                  type="checkbox"
                  name={ruleField(i, 'which')}
                  value={String(which)}
                  checked={rule.which.includes(String(which))}
                  class="size-5 shrink-0 accent-primary"
                />
                {whichWords[which]()}
              </label>
            {/each}
          </div>
        </fieldset>
        <div class="flex flex-col gap-2">
          <Label for={ruleField(i, 'day')}>{m['schedule.weekday']()}</Label>
          <NativeSelect
            class="w-fit!"
            id={ruleField(i, 'day')}
            name={ruleField(i, 'day')}
            value={rule.day}
          >
            {#each weekdays as day (day)}
              <NativeSelectOption value={String(day)}>
                {weekdayName(day, locale)}
              </NativeSelectOption>
            {/each}
          </NativeSelect>
        </div>
      {/if}
      <div class="flex flex-col gap-2">
        <Label for={ruleField(i, 'start')}>{m['schedule.start']()}</Label>
        <Input
          id={ruleField(i, 'start')}
          name={ruleField(i, 'start')}
          type="date"
          required={editor.running}
          min={starts.earliest}
          max={starts.latest}
          class="w-fit!"
          value={rule.start || today}
          aria-describedby="{ruleField(i, 'start')}-hint"
        />
        <p id="{ruleField(i, 'start')}-hint" class="text-sm text-muted-foreground">
          {m['schedule.start-hint']()}
        </p>
      </div>
      {#if editor.applies(i, 'weeks', 'months', 'weekdays-of-month')}
        <fieldset class="flex min-w-0 flex-col gap-3">
          <legend class="mb-1 text-sm font-medium">{m['schedule.season-legend']()}</legend>
          <label class="flex min-h-11 items-center gap-3">
            <input
              type="checkbox"
              name={ruleField(i, 'seasonal')}
              value="on"
              checked={rule.seasonal === 'on'}
              onchange={editor.chooseSeason(i)}
              class="size-5 shrink-0 accent-primary"
            />
            {m['schedule.seasonal']()}
          </label>
          {#if editor.inSeason(i)}
            {#each seasonEnds as end (end.day)}
              <div class="flex flex-wrap gap-3">
                <div class="flex flex-col gap-2">
                  <Label for={ruleField(i, end.day)}>{end.dayLabel()}</Label>
                  <Input
                    id={ruleField(i, end.day)}
                    name={ruleField(i, end.day)}
                    type="number"
                    inputmode="numeric"
                    required={editor.running}
                    min={1}
                    max={31}
                    step={1}
                    class="w-24!"
                    value={rule[end.day]}
                  />
                </div>
                <div class="flex flex-col gap-2">
                  <Label for={ruleField(i, end.month)}>{end.monthLabel()}</Label>
                  <NativeSelect
                    class="w-fit!"
                    id={ruleField(i, end.month)}
                    name={ruleField(i, end.month)}
                    value={rule[end.month]}
                  >
                    {#each months as month (month)}
                      <NativeSelectOption value={String(month)}>
                        {monthName(month, locale)}
                      </NativeSelectOption>
                    {/each}
                  </NativeSelect>
                </div>
              </div>
            {/each}
          {/if}
        </fieldset>
      {/if}
      <!-- Sends the form without saving; leads back to the button that adds a rule. -->
      <Button
        type="submit"
        name="change"
        value="remove-rule-{i}"
        formaction="{action}#{values.rules.length === 1 ? 'rules' : 'add-rule'}"
        formnovalidate
        variant="outline"
        class="self-start"
      >
        {m['schedule.remove-rule']({ number })}
      </Button>
    </fieldset>
  {/each}
  {#if values.rules.length < advancedSchedule.rules}
    <!-- Leads to the new rule. Without rules, the summary's link to them leads here. -->
    <Button
      id={values.rules.length === 0 ? 'rules' : 'add-rule'}
      type="submit"
      name="change"
      value="add-rule"
      formaction="{action}#{ruleField(values.rules.length, 'kind')}"
      formnovalidate
      variant="outline"
      class="self-start"
    >
      {m['schedule.add-rule']()}
    </Button>
  {/if}
  <FieldProblem id="rules-problem" problem={problemOf('rules')} />
</fieldset>
{#each dateLists as list (list.field)}
  <fieldset
    class="flex min-w-0 flex-col gap-3"
    hidden={!apply}
    disabled={!apply}
    aria-describedby={describedBy(list.field)}
    oninput={editor.follow}
    onchange={editor.follow}
  >
    <legend class="mb-1 text-sm font-medium">{list.legend()}</legend>
    <p id="{list.field}-hint" class="text-sm text-muted-foreground">{list.hint()}</p>
    {#each values[list.field] as date, i (i)}
      {@const number = i + 1}
      {@const id = i === 0 ? list.field : `${list.field}-${String(i)}`}
      <div class="flex flex-wrap items-end gap-3">
        <div class="flex flex-col gap-2">
          <Label for={id}>{list.label({ number })}</Label>
          <Input
            {id}
            name={list.field}
            type="date"
            min={dates.earliest}
            max={dates.latest}
            class="w-fit!"
            value={date}
            aria-invalid={invalid.includes(list.field) || undefined}
          />
        </div>
        <Button
          type="submit"
          name="change"
          value="remove-{list.row}-{i}"
          formaction="{action}#add-{list.row}"
          formnovalidate
          variant="outline"
        >
          {list.remove({ number })}
        </Button>
      </div>
    {/each}
    {#if values[list.field].length < advancedSchedule[list.field]}
      {@const next = values[list.field].length}
      <Button
        id="add-{list.row}"
        type="submit"
        name="change"
        value="add-{list.row}"
        formaction="{action}#{next === 0 ? list.field : `${list.field}-${String(next)}`}"
        formnovalidate
        variant="outline"
        class="self-start"
      >
        {list.add()}
      </Button>
    {/if}
    <FieldProblem id="{list.field}-problem" problem={problemOf(list.field)} />
  </fieldset>
{/each}
{#if apply && editor.words}
  <p class="text-sm">{m['schedule.in-words']({ words: editor.words })}</p>
{/if}
