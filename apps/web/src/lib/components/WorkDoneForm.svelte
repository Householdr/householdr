<script lang="ts">
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { NativeSelect, NativeSelectOption } from '#lib/components/ui/native-select/index.js';
  import { enhance } from '#lib/enhance.js';
  import type { WorkDone } from '#lib/hooks/use-work-done.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  /**
   * Which task was done beside this week's plan, ahead or extra, and by whom (ADR-0002 §4,
   * clarification).
   */
  let {
    work,
    hint,
    id,
    alone,
  }: {
    work: WorkDone;
    /** What helps to choose the task. */
    hint: string;
    /** For extra work, its id, so that it is logged once. */
    id?: string;
    /** In a household of one, its only member, who did it (ADR-0036 §2). */
    alone?: string | undefined;
  } = $props();
  const problems = $derived(work.problem?.fields ?? []);
</script>

<form method="POST" use:enhance={work.send} class="flex flex-col gap-4">
  {#if id !== undefined}
    <input type="hidden" name="id" value={id} />
  {/if}
  <div class="flex flex-col gap-2">
    <Label for="choice">{m['work.which']()}</Label>
    <NativeSelect
      id="choice"
      name="choice"
      required
      aria-describedby="choice-hint"
      choose={m['form.choose']()}
      bind:value={() => work.chosen, (value) => (work.chosen = value)}
    >
      {#each work.choices as choice (choice.value)}
        <NativeSelectOption value={choice.value}>{choice.label}</NativeSelectOption>
      {/each}
    </NativeSelect>
    {#if work.choices.some(({ day }) => day)}
      <!-- The day of the chosen one, which a closed list cuts off after a long name. All take the same
           place, so another choice moves nothing. Without scripts it can't follow the choice. -->
      <div class="grid text-sm [@media(scripting:none)]:hidden">
        {#each work.choices as { value, day } (value)}
          <p class={['col-start-1 row-start-1', value !== work.chosen && 'invisible']}>{day}</p>
        {/each}
      </div>
    {/if}
    <p id="choice-hint" class="text-sm text-muted-foreground">{hint}</p>
  </div>
  {#if alone !== undefined}
    <input type="hidden" name="doer" value={alone} />
  {:else}
    <fieldset
      id={work.who}
      tabindex="-1"
      aria-describedby={problems.length > 0 ? 'who-problem' : undefined}
      class="flex min-w-0 flex-col"
    >
      <legend class="mb-1 font-semibold">{m['plan.who']()}</legend>
      <FieldProblem id="who-problem" problem={problems[0]?.problem} />
      {#each work.people as person (person.id)}
        <!-- The label around the box makes the whole line its target (UI-8). -->
        <label class="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            name="doer"
            value={person.id}
            defaultChecked={person.checked}
            class="size-5 shrink-0 accent-primary"
          />
          <span class="min-w-0 wrap-break-word">{person.name}</span>
        </label>
      {/each}
    </fieldset>
  {/if}
  <Button type="submit" class="w-full">{m['plan.mark-done-button']()}</Button>
</form>
