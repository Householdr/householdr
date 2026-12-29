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
   * A template of the catalogue to tick (ADR-0007 §2 step 4): its name, what it involves, how often
   * and how long it is to begin with; one counted from when it was last done also asks when that
   * was, a day no later than `today`, or none if nobody knows (ADR-0004 §8), described by the
   * page's one hint about that, `hint` by its id. `chosen`, `lastDone` and `problem` are what the
   * form was refused with; `none`, on the first template, that nothing was ticked.
   */
  let {
    template,
    today,
    hint,
    chosen,
    lastDone,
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
    /** `YYYY-MM-DD`, in the household's time zone. */
    today: string;
    hint: string;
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

<li class="@container flex flex-col gap-2 p-4">
  <!-- Below the box where there is no room beside it: large text on a small screen (UI-16). -->
  <label class="flex min-h-11 flex-col gap-3 @min-[14rem]:flex-row @min-[14rem]:items-center">
    <input
      {id}
      type="checkbox"
      name="template"
      value={template.key}
      checked={chosen}
      aria-describedby={none ? `${choicesProblemId} ${id}-about` : `${id}-about`}
      class="size-5 shrink-0 accent-primary"
    />
    <span id="{id}-name" class="min-w-0 font-medium wrap-break-word">{template.name}</span>
  </label>
  <p id="{id}-about" class="text-sm wrap-break-word">{template.description}</p>
  <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
    <dt class="text-muted-foreground">{m['tasks.how-often']()}</dt>
    <dd>{howOften(template, locale)}</dd>
    <dt class="text-muted-foreground">{m['tasks.how-long']()}</dt>
    <dd>{minutesText(template.duration, locale)}</dd>
  </dl>
  {#if template.every}
    <div class="flex flex-col gap-2">
      <!-- Named with its task, as every task of the list asks the same. -->
      <Label id="{day}-label" for={day}>{m['catalogue.last-done']()}</Label>
      <Input
        id={day}
        name={day}
        type="date"
        max={today}
        value={lastDone}
        class="w-fit!"
        aria-labelledby="{day}-label {id}-name"
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? `${hint} ${day}-problem` : hint}
      />
      <FieldProblem id="{day}-problem" {problem} />
    </div>
  {/if}
</li>
