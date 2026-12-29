<script lang="ts">
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { NativeSelect, NativeSelectOption } from '#lib/components/ui/native-select/index.js';
  import type { PatternValues } from '#lib/home-pattern.js';
  import { weekdayName } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PatternField } from '@householdr/application';
  import { weekdays } from '@householdr/domain';

  /**
   * When someone is usually here (ADR-0005 §2, clarification): the shape, and its fields in the
   * order they are said. The styles hide those of the other shapes, so it works without scripts
   * (CODE-10); the server reads only those of the shape chosen.
   */
  let {
    values,
    problems,
    starts,
    locale,
  }: {
    values: PatternValues;
    /** Why the server refused a field, by its name (CODE-13). */
    problems: Partial<Record<PatternField, string>>;
    /** The dates one of every other week can be placed by, `YYYY-MM-DD`. */
    starts: { from: string; to: string };
    locale: string;
  } = $props();

  const kinds = [
    { value: 'days', label: m['pattern.kind-days'] },
    { value: 'week', label: m['pattern.kind-week'] },
    { value: 'fortnight', label: m['pattern.kind-fortnight'] },
  ] as const;

  /** A field's own attributes: its hint, if it has one, and its problem (UI-10). */
  const attributes = (field: PatternField, hint?: string) => ({
    'aria-invalid': problems[field] ? true : undefined,
    'aria-describedby':
      [hint, problems[field] && `${field}-problem`].filter(Boolean).join(' ') || undefined,
  });
</script>

{#snippet dayField(field: 'fromDay' | 'toDay', label: string)}
  <Label for={field}>{label}</Label>
  <NativeSelect class="w-fit!" id={field} name={field} value={values[field]} {...attributes(field)}>
    {#each weekdays as day (day)}
      <NativeSelectOption value={String(day)}>{weekdayName(day, locale)}</NativeSelectOption>
    {/each}
  </NativeSelect>
  <FieldProblem id="{field}-problem" problem={problems[field]} />
{/snippet}

{#snippet timeField(field: 'from' | 'to', label: string, hint?: string)}
  <Label for={field}>{label}</Label>
  <Input
    id={field}
    name={field}
    type="time"
    class="w-fit!"
    value={values[field]}
    {...attributes(field, hint)}
  />
{/snippet}

<div class="group/shape flex flex-col gap-4">
  <fieldset class="flex min-w-0 flex-col gap-1" {...attributes('kind')}>
    <legend class="mb-1 text-sm font-medium">{m['pattern.kind']()}</legend>
    {#each kinds as kind (kind.value)}
      <label class="flex min-h-11 items-center gap-3">
        <input
          type="radio"
          id="kind-{kind.value}"
          name="kind"
          value={kind.value}
          checked={values.kind === kind.value}
          class="size-5 shrink-0 accent-primary"
        />
        {kind.label()}
      </label>
    {/each}
    <FieldProblem id="kind-problem" problem={problems.kind} />
  </fieldset>

  <fieldset
    id="days"
    tabindex="-1"
    class="flex min-w-0 flex-col gap-1 group-has-[#kind-days:not(:checked)]/shape:hidden"
    {...attributes('days')}
  >
    <legend class="mb-1 text-sm font-medium">{m['pattern.on']()}</legend>
    <div class="flex flex-wrap gap-x-4">
      {#each weekdays as day (day)}
        <label class="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            name="days"
            value={String(day)}
            checked={values.days.includes(String(day))}
            class="size-5 shrink-0 accent-primary"
          />
          {weekdayName(day, locale)}
        </label>
      {/each}
    </div>
    <FieldProblem id="days-problem" problem={problems.days} />
  </fieldset>
  <div class="flex flex-col gap-2 group-has-[#kind-week:not(:checked)]/shape:hidden">
    {@render dayField('fromDay', m['pattern.from-day']())}
  </div>
  <div class="flex flex-col gap-2 group-has-[#kind-fortnight:not(:checked)]/shape:hidden">
    <Label for="start">{m['pattern.start']()}</Label>
    <Input
      id="start"
      name="start"
      type="date"
      min={starts.from}
      max={starts.to}
      class="w-fit!"
      value={values.start}
      {...attributes('start', 'start-hint')}
    />
    <p id="start-hint" class="text-sm text-muted-foreground">{m['pattern.start-hint']()}</p>
    <FieldProblem id="start-problem" problem={problems.start} />
  </div>
  <div class="flex flex-col gap-2">
    {@render timeField('from', m['pattern.from']())}
    <FieldProblem id="from-problem" problem={problems.from} />
  </div>
  <div class="flex flex-col gap-2 group-has-[#kind-days:checked]/shape:hidden">
    {@render dayField('toDay', m['pattern.to-day']())}
  </div>
  <div class="flex flex-col gap-2">
    {@render timeField('to', m['pattern.to'](), 'to-hint')}
    <p
      id="to-hint"
      class="text-sm text-muted-foreground group-has-[#kind-days:not(:checked)]/shape:hidden"
    >
      {m['pattern.to-hint']()}
    </p>
    <FieldProblem id="to-problem" problem={problems.to} />
  </div>
</div>
