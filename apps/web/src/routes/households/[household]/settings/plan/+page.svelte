<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { NativeSelect, NativeSelectOption } from '#lib/components/ui/native-select/index.js';
  import { enhance } from '#lib/enhance.js';
  import { usePlanSettings } from '#lib/hooks/use-plan-settings.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import { sectionLink } from '#lib/sections.js';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  /** What the form shows: what was entered when saving didn't work, the saved settings otherwise. */
  const values = $derived(form?.values ?? data.settings);
  const settings = usePlanSettings(() => data);
  const invalid = $derived(form?.invalid ?? []);
  const refused = $derived(settings.choices.filter(({ field }) => invalid.includes(field)));
</script>

<svelte:head>
  <title>{m['plan-settings.page-title']()}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['plan-settings.title']()}
    trail={[
      sectionLink('household', params.household),
      {
        href: resolve('/households/[household]/settings', { household: params.household }),
        text: m['settings.title'](),
      },
    ]}
    status={form?.saved ? m['settings.saved']() : ''}
  />

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.conflict}
      {@const { changedBy, current } = form.conflict}
      <ErrorSummary
        heading={m['settings.failed']()}
        message={changedBy
          ? m['settings.conflict']({ name: changedBy })
          : m['settings.conflict-someone']()}
      />
      <!-- The settings as they are now, to compare with what is still in the form (ADR-0019 §5). -->
      <section aria-labelledby="current" class="flex flex-col gap-2 rounded-lg bg-muted p-4">
        <h2 id="current" class="font-semibold">{m['settings.current']()}</h2>
        <dl class="flex flex-col gap-2 text-sm">
          {#each settings.choices as choice (choice.field)}
            <div>
              <dt class="text-muted-foreground">{choice.label}</dt>
              <dd>{settings.wordsOf(choice, current[choice.field])}</dd>
            </div>
          {/each}
        </dl>
      </section>
    {:else if invalid.length > 0}
      <!-- The day may be no choice any more, so why it wasn't saved is said here too. -->
      <ErrorSummary
        heading={m['settings.failed']()}
        message={invalid.includes('weekStart')
          ? m['plan-settings.invalid-week-start']()
          : m['household-setup.check']()}
        fields={refused.map(({ field, problem }) => ({ id: field, problem }))}
      />
    {/if}
  {/key}

  <Card>
    <!-- Not reset once saved: it would lose the values that stayed the same. -->
    <form
      method="POST"
      action="?/save"
      use:enhance={() =>
        ({ update }) =>
          update({ reset: false })}
      class="flex flex-col gap-4"
    >
      <input type="hidden" name="version" value={values.version} />
      {#if settings.fixedDay}
        <p>{settings.fixedDay}</p>
      {/if}
      {#each settings.choices as { field, label, options, problem, hint } (field)}
        {@const isRefused = refused.some((choice) => choice.field === field)}
        <div class="flex flex-col gap-2">
          <Label for={field}>{label}</Label>
          <NativeSelect
            id={field}
            name={field}
            required
            value={String(values[field] ?? '')}
            aria-invalid={isRefused || undefined}
            aria-describedby={[hint && `${field}-hint`, isRefused && `${field}-problem`]
              .filter(Boolean)
              .join(' ') || undefined}
          >
            {#each options as option (option.value)}
              <NativeSelectOption value={option.value}>{option.words}</NativeSelectOption>
            {/each}
          </NativeSelect>
          {#if hint}
            <p id="{field}-hint" class="text-sm text-muted-foreground">{hint}</p>
          {/if}
          <FieldProblem id="{field}-problem" problem={isRefused ? problem : undefined} />
        </div>
      {/each}
      <p class="text-sm text-muted-foreground">
        {data.alone ? m['settings.logged-alone']() : m['settings.logged']()}
      </p>
      <Button type="submit" class="wide-on-phone">{m['settings.save']()}</Button>
    </form>
  </Card>
</main>
