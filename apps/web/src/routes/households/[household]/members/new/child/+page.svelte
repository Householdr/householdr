<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import MemberAdded from '#lib/components/MemberAdded.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance } from '#lib/enhance.js';
  import { m } from '#lib/paraglide/messages.js';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import { sectionLink } from '#lib/sections.js';
  import type { NewChildProblem } from '@householdr/application';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();

  /** Why the server refused the child's profile, in words, next to the field it is about. */
  const problems: Record<NewChildProblem, { field: string; problem: () => string }> = {
    name: { field: 'name', problem: m['household.invalid-name'] },
    birthDate: { field: 'birth-date', problem: m['household.invalid-birth-date'] },
    adult: { field: 'birth-date', problem: m['household.child-is-adult'] },
    consent: { field: 'consent', problem: m['household.invalid-consent'] },
  };
  const refused = $derived(
    (form?.problems ?? []).map((problem) => ({
      id: problems[problem].field,
      problem: problems[problem].problem(),
    })),
  );
  const problemOf = (field: string) => refused.find(({ id }) => id === field)?.problem;

  /** A field's own attributes for its problem, if the server refused it (UI-10). */
  const problemAttributes = (field: string) =>
    problemOf(field) === undefined
      ? {}
      : { 'aria-invalid': true, 'aria-describedby': `${field}-problem` };
</script>

<svelte:head>
  <title>{m['household.add-child-page']({ household: data.household })}</title>
</svelte:head>

<main class="page">
  <PageHeader
    title={m['household.add-child']()}
    trail={[sectionLink('household', params.household)]}
    status={form?.added ? m['household.child-added']({ name: form.added }) : ''}
  />

  <MemberAdded
    name={form?.added}
    privacy={data.privacy}
    setup={data.setup !== null}
    household={params.household}
  />

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.problems}
      <ErrorSummary
        heading={m['household.add-failed']()}
        message={m['household.check']()}
        fields={refused}
      />
    {/if}
  {/key}

  <Card>
    <!-- Only someone with parental responsibility adds a child (ADR-0007 §2, ADR-0039 §2). -->
    <p>{m['household.add-child-intro']()}</p>

    <form method="POST" use:enhance class="flex max-w-md flex-col gap-4">
      <div class="flex flex-col gap-2">
        <Label for="name">{m['household.name']()}</Label>
        <Input
          id="name"
          name="name"
          autocomplete="off"
          required
          maxlength={100}
          value={form?.values?.name ?? ''}
          {...problemAttributes('name')}
        />
        <FieldProblem id="name-problem" problem={problemOf('name')} />
      </div>
      <div class="flex flex-col gap-2">
        <Label for="birth-date">{m['household.birth-date']()}</Label>
        <Input
          id="birth-date"
          name="birthDate"
          type="date"
          required
          value={form?.values?.birthDate ?? ''}
          {...problemAttributes('birth-date')}
        />
        <FieldProblem id="birth-date-problem" problem={problemOf('birth-date')} />
      </div>
      <div class="flex flex-col gap-1">
        <!-- Never ticked before the head ticks it (PRIN-14); the label around the box makes the
             whole sentence its target (UI-8). -->
        <!-- The language of the sentence, which the consent is kept with (ADR-0010 §9). -->
        <input type="hidden" name="shown-in" value={getLocale()} />
        <label class="flex min-h-11 items-start gap-3 py-2">
          <input
            id="consent"
            name="consent"
            type="checkbox"
            class="mt-0.5 size-5 shrink-0 accent-primary"
            required
            checked={form?.values?.consent ?? false}
            {...problemAttributes('consent')}
          />
          {m['household.child-consent']()}
        </label>
        <FieldProblem id="consent-problem" problem={problemOf('consent')} />
      </div>
      <!-- One filled button: once someone is added, that is the one to continue. -->
      <Button
        type="submit"
        variant={form?.added && data.setup ? 'outline' : 'default'}
        class="wide-on-phone"
      >
        {m['household.add']()}
      </Button>
    </form>
  </Card>
</main>
