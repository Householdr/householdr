<script lang="ts">
  import { resolve } from '$app/paths';
  import type { Attachment } from 'svelte/attachments';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { balancePoints } from '#lib/balance-points.js';
  import { correctionReasonWords } from '#lib/correction-reasons.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { CorrectionField } from '@householdr/application';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();

  const directions = [
    { value: 'up', words: m['correct-balance.up'] },
    { value: 'down', words: m['correct-balance.down'] },
  ];
  const problems: Record<CorrectionField, () => string> = {
    direction: m['correct-balance.invalid-direction'],
    points: () => m['correct-balance.invalid-points']({ max: data.max }),
    reason: m['correct-balance.invalid-reason'],
  };
  const invalid = $derived(form && 'invalid' in form ? (form.invalid ?? []) : []);
  const problemOf = (field: CorrectionField) =>
    invalid.includes(field) ? problems[field]() : undefined;
  /** What the filled in correction does, until it is confirmed or changed. */
  const check = $derived(form && 'check' in form ? form.check : undefined);

  /** The next step takes the focus, so a screen reader reads on from there. */
  const focus: Attachment<HTMLElement> = (step) => {
    step.focus();
  };
</script>

<svelte:head>
  <title>{m['correct-balance.page-title']({ name: data.name })}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold wrap-break-word">
    {m['correct-balance.title']({ name: data.name })}
  </h1>

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if invalid.length > 0}
      <ErrorSummary
        heading={m['correct-balance.failed']()}
        message={m['correct-balance.check']()}
        fields={invalid.map((field) => ({ id: `correct-${field}`, problem: problems[field]() }))}
      />
    {:else if form && 'changed' in form && form.changed}
      <ErrorSummary
        heading={m['correct-balance.failed']()}
        message={m['correct-balance.changed']()}
      />
    {/if}
  {/key}

  {#if check && form}
    <!-- svelte-ignore a11y_autofocus -->
    <section
      aria-labelledby="confirm"
      tabindex="-1"
      autofocus={!form.changed}
      {@attach form.changed ? undefined : focus}
      class="flex flex-col gap-4"
    >
      <h2 id="confirm" class="text-lg font-semibold">{m['correct-balance.confirm-title']()}</h2>
      <dl class="flex flex-col gap-2">
        <div class="flex flex-wrap justify-between gap-x-6">
          <dt>{m['correct-balance.before']()}</dt>
          <dd class="tabular-nums">{balancePoints(check.before, data.locale)}</dd>
        </div>
        <div class="flex flex-wrap justify-between gap-x-6">
          <dt>{m['balances.change']()}</dt>
          <dd class="tabular-nums">{balancePoints(check.change, data.locale)}</dd>
        </div>
        <div class="flex flex-wrap justify-between gap-x-6">
          <dt>{m['correct-balance.after']()}</dt>
          <dd class="font-semibold tabular-nums">{balancePoints(check.after, data.locale)}</dd>
        </div>
        <div class="flex flex-wrap justify-between gap-x-6">
          <dt>{m['correct-balance.reason']()}</dt>
          <dd>{correctionReasonWords[check.reason]()}</dd>
        </div>
      </dl>
      <p>{m['correct-balance.seen']()}</p>
      <form method="POST" action="?/confirm" use:enhance class="flex flex-wrap gap-2">
        <input type="hidden" name="id" value={check.id} />
        <input type="hidden" name="before" value={check.before} />
        {#each Object.entries(form.values) as [name, value] (name)}
          <input type="hidden" {name} {value} />
        {/each}
        <Button type="submit">{m['correct-balance.confirm']()}</Button>
        <Button type="submit" variant="outline" formaction="?/change">
          {m['correct-balance.change']()}
        </Button>
      </form>
    </section>
  {:else}
    <p>{m['correct-balance.now']({ points: balancePoints(data.balance, data.locale) })}</p>
    <p>{m['correct-balance.intro']()}</p>

    <form method="POST" action="?/check" use:enhance class="flex flex-col gap-6">
      <!-- Radios can't be marked invalid (ARIA 1.2); the group is described by its problem. -->
      <fieldset
        class="flex min-w-0 flex-col gap-1"
        aria-describedby={problemOf('direction') ? 'correct-direction-problem' : undefined}
      >
        <legend class="mb-1 text-sm font-medium">{m['correct-balance.direction']()}</legend>
        {#each directions as { value, words }, i (value)}
          <label class="flex min-h-11 items-center gap-3">
            <input
              id={i === 0 ? 'correct-direction' : undefined}
              type="radio"
              name="direction"
              {value}
              required
              checked={form?.values.direction === value}
              class="size-5 shrink-0 accent-primary"
            />
            {words()}
          </label>
        {/each}
        <FieldProblem id="correct-direction-problem" problem={problemOf('direction')} />
      </fieldset>

      <div class="flex flex-col gap-2">
        <Label for="correct-points">{m['correct-balance.points']()}</Label>
        <Input
          id="correct-points"
          name="points"
          type="number"
          inputmode="numeric"
          min={1}
          max={data.max}
          step={1}
          required
          class="w-28!"
          value={form?.values.points ?? ''}
          aria-invalid={problemOf('points') ? true : undefined}
          aria-describedby={problemOf('points')
            ? 'correct-points-hint correct-points-problem'
            : 'correct-points-hint'}
        />
        <p id="correct-points-hint" class="text-sm text-muted-foreground">
          {m['correct-balance.points-hint']({ max: data.max })}
        </p>
        <FieldProblem id="correct-points-problem" problem={problemOf('points')} />
      </div>

      <fieldset
        class="flex min-w-0 flex-col gap-1"
        aria-describedby={problemOf('reason') ? 'correct-reason-problem' : undefined}
      >
        <legend class="mb-1 text-sm font-medium">{m['correct-balance.reason']()}</legend>
        {#each data.reasons as reason, i (reason)}
          <label class="flex min-h-11 items-center gap-3">
            <input
              id={i === 0 ? 'correct-reason' : undefined}
              type="radio"
              name="reason"
              value={reason}
              required
              checked={form?.values.reason === reason}
              class="size-5 shrink-0 accent-primary"
            />
            {correctionReasonWords[reason]()}
          </label>
        {/each}
        <FieldProblem id="correct-reason-problem" problem={problemOf('reason')} />
      </fieldset>

      <Button type="submit">{m['correct-balance.next']()}</Button>
    </form>
  {/if}

  <a
    href={resolve('/households/[household]/balances', { household: params.household })}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['correct-balance.back']()}
  </a>
</main>
