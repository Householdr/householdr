<script lang="ts">
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import {
    choiceId,
    choicesProblemId,
    lastDoneId,
  } from '#lib/hooks/use-template-choices.svelte.js';
  import { minutesText } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import { howOften } from '#lib/task-words.js';
  import type { Repeat } from '@householdr/application';
  import type { Interval, TemplateKey } from '@householdr/domain';

  /**
   * A template of the catalogue to tick, a row of its table (ADR-0007 §2 step 4): its name, what it
   * involves, how often and how long it is to begin with; one counted from when it was last done
   * also asks when that was, a day no later than `today`, or none if nobody knows (ADR-0004 §8),
   * described by the page's one hint about that, `hint` by its id. `problem` is why that day won't
   * do; `none`, on the first template, that nothing was ticked. A row that isn't `shown` stays in
   * the form. In a narrow table, a row's cells are below each other, each with its column's name.
   */
  let {
    template,
    today,
    hint,
    shown,
    chosen = $bindable(),
    lastDone = $bindable(),
    problem,
    none = false,
    locale,
  }: {
    template: {
      key: TemplateKey;
      name: string;
      description: string;
      duration: number;
      frequency: Repeat;
      every?: Interval | undefined;
    };
    /** `YYYY-MM-DD`, in the household's time zone; none while the browser shouldn't check the day. */
    today: string | undefined;
    hint: string;
    shown: boolean;
    chosen: boolean;
    /** `YYYY-MM-DD`, or empty. */
    lastDone: string;
    problem: string | undefined;
    none?: boolean;
    /** The locale values are written in: the page's language, the account's conventions (ADR-0008 §6). */
    locale: string;
  } = $props();

  const id = $derived(choiceId(template.key));
  const day = $derived(lastDoneId(template.key));
</script>

<!-- A cell's column, seen only where the row of them isn't: a screen reader has that row anyway. -->
{#snippet column(name: string)}
  <span aria-hidden="true" class="text-muted-foreground @2xl:hidden">{name}</span>
{/snippet}

<!-- The name is below the box where there is no room beside it: large text on a small screen (UI-16).
     Its roles are written out for Safari, as the table's are. -->
<!-- svelte-ignore a11y_no_redundant_roles -->
<tr
  role="row"
  hidden={!shown}
  class="flex flex-col gap-x-2 border-t py-3 @min-[14rem]:grid @min-[14rem]:grid-cols-[auto_1fr] @2xl:table-row"
>
  <td role="cell" class="align-top @2xl:py-3">
    <label for={id} class="flex size-11 items-center justify-center">
      <input
        {id}
        type="checkbox"
        name="template"
        value={template.key}
        bind:checked={chosen}
        aria-labelledby="{id}-name"
        aria-describedby={none ? `${choicesProblemId} ${id}-about` : `${id}-about`}
        class="size-5 shrink-0 accent-primary"
      />
    </label>
  </td>
  <th scope="row" role="rowheader" class="text-start align-top font-normal @2xl:py-3 @2xl:pe-4">
    <label for={id} class="-mb-1 flex min-h-11 items-center font-medium">
      <span id="{id}-name" class="min-w-0 wrap-break-word">{template.name}</span>
    </label>
    <span id="{id}-about" class="block text-sm wrap-break-word">{template.description}</span>
  </th>
  <td role="cell" class="pt-2 align-top text-sm @min-[14rem]:col-start-2 @2xl:py-6 @2xl:pe-4">
    {@render column(m['tasks.how-often']())}
    {howOften(template, locale)}
    {#if template.every}
      <div class="flex flex-col gap-2 pt-2">
        <!-- Named with its task, as every task of the list asks the same. -->
        <Label id="{day}-label" for={day}>{m['catalogue.last-done']()}</Label>
        <Input
          id={day}
          name={day}
          type="date"
          max={today}
          bind:value={lastDone}
          class="w-fit!"
          aria-labelledby="{day}-label {id}-name"
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${hint} ${day}-problem` : hint}
        />
        <FieldProblem id="{day}-problem" {problem} />
      </div>
    {/if}
  </td>
  <td
    role="cell"
    class="pt-2 align-top text-sm @min-[14rem]:col-start-2 @2xl:py-6 @2xl:whitespace-nowrap"
  >
    {@render column(m['tasks.how-long']())}
    {minutesText(template.duration, locale)}
  </td>
</tr>
