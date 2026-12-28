<script lang="ts">
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { NativeSelect, NativeSelectOption } from '#lib/components/ui/native-select/index.js';
  import {
    setupProblems,
    type SetupField,
    type useHouseholdFields,
  } from '#lib/hooks/use-household-fields.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  interface Props {
    household: ReturnType<typeof useHouseholdFields>;
    /** The fields the server refused. */
    invalid: readonly SetupField[];
    /** Where the terms to accept are, if any (ADR-0007 §2, clarification). */
    terms: string | null;
    /** Whether the head's own language is asked too: not of someone who has an account. */
    ownLanguage?: boolean;
  }
  // The fields of a new household and its head, the first step of onboarding (ADR-0007 §2).
  let { household, invalid, terms, ownLanguage = false }: Props = $props();
  const fields = $derived(household.fields);

  const problemOf = (field: SetupField) =>
    invalid.includes(field) ? setupProblems[field]() : undefined;

  /** A field's own attributes for its problem, if the server refused it (UI-10). */
  const problemAttributes = (field: SetupField, hint?: string) => {
    const refusedHere = invalid.includes(field);
    const describedBy = [hint, refusedHere ? `${field}-problem` : undefined].filter(Boolean);
    return {
      'aria-invalid': refusedHere || undefined,
      'aria-describedby': describedBy.length > 0 ? describedBy.join(' ') : undefined,
    };
  };
</script>

<fieldset class="flex min-w-0 flex-col gap-4">
  <legend class="mb-4 text-lg font-semibold">{m['household-setup.household']()}</legend>
  <div class="flex flex-col gap-2">
    <Label for="name">{m['household-setup.household-name']()}</Label>
    <Input
      id="name"
      name="name"
      autocomplete="off"
      required
      maxlength={100}
      bind:value={fields.name}
      {...problemAttributes('name')}
    />
    <FieldProblem id="name-problem" problem={problemOf('name')} />
  </div>
  <div class="flex flex-col gap-2">
    <Label for="country">{m['household-setup.country']()}</Label>
    <NativeSelect
      id="country"
      name="country"
      class="w-full"
      required
      bind:value={() => fields.country, household.chooseCountry}
      {...problemAttributes('country')}
    >
      <NativeSelectOption value="">
        {m['household-setup.choose-country']()}
      </NativeSelectOption>
      {#each household.countryOptions as country (country.code)}
        <NativeSelectOption value={country.code}>{country.name}</NativeSelectOption>
      {/each}
    </NativeSelect>
    <FieldProblem id="country-problem" problem={problemOf('country')} />
  </div>
  <div class="flex flex-col gap-2">
    <Label for="timeZone">{m['household-setup.time-zone']()}</Label>
    <NativeSelect
      id="timeZone"
      name="timeZone"
      class="w-full"
      required
      disabled={household.timeZones.length === 0}
      bind:value={fields.timeZone}
      {...problemAttributes('timeZone')}
    >
      {#each household.timeZones as option (option.timeZone)}
        <NativeSelectOption value={option.timeZone}>{option.name}</NativeSelectOption>
      {/each}
    </NativeSelect>
    <FieldProblem id="timeZone-problem" problem={problemOf('timeZone')} />
  </div>
  <div class="flex flex-col gap-2">
    <Label for="language">{m['household-setup.language']()}</Label>
    <NativeSelect
      id="language"
      name="language"
      class="w-full"
      required
      bind:value={fields.language}
      {...problemAttributes('language', 'language-hint')}
    >
      {#each household.languageOptions as language (language.code)}
        <NativeSelectOption value={language.code} lang={language.code}>
          {language.name}
        </NativeSelectOption>
      {/each}
    </NativeSelect>
    <p id="language-hint" class="text-sm text-muted-foreground">
      {m['household-setup.language-hint']()}
    </p>
    <FieldProblem id="language-problem" problem={problemOf('language')} />
  </div>
  <div class="flex flex-col gap-2">
    <Label for="weekStartDay">{m['household-setup.week-start']()}</Label>
    <NativeSelect
      id="weekStartDay"
      name="weekStartDay"
      class="w-full"
      required
      bind:value={fields.weekStartDay}
      {...problemAttributes('weekStartDay')}
    >
      {#each household.weekdays as weekday (weekday.day)}
        <NativeSelectOption value={String(weekday.day)}>{weekday.name}</NativeSelectOption>
      {/each}
    </NativeSelect>
    <FieldProblem id="weekStartDay-problem" problem={problemOf('weekStartDay')} />
  </div>
</fieldset>

<fieldset class="flex min-w-0 flex-col gap-4">
  <legend class="mb-4 text-lg font-semibold">{m['household-setup.you']()}</legend>
  <div class="flex flex-col gap-2">
    <Label for="headName">{m['household-setup.your-name']()}</Label>
    <Input
      id="headName"
      name="headName"
      autocomplete="name"
      required
      maxlength={100}
      bind:value={fields.headName}
      {...problemAttributes('headName')}
    />
    <FieldProblem id="headName-problem" problem={problemOf('headName')} />
  </div>
  {#if ownLanguage}
    <div class="flex flex-col gap-2">
      <Label for="headLanguage">{m['household-setup.your-language']()}</Label>
      <NativeSelect
        id="headLanguage"
        name="headLanguage"
        class="w-full"
        required
        bind:value={fields.headLanguage}
        {...problemAttributes('headLanguage')}
      >
        {#each household.languageOptions as language (language.code)}
          <NativeSelectOption value={language.code} lang={language.code}>
            {language.name}
          </NativeSelectOption>
        {/each}
      </NativeSelect>
      <FieldProblem id="headLanguage-problem" problem={problemOf('headLanguage')} />
    </div>
  {/if}
  <div class="flex flex-col gap-1">
    <!-- The label around the box makes the whole line its target (UI-8). -->
    <label class="flex min-h-11 items-center gap-3">
      <input
        id="adult"
        name="adult"
        type="checkbox"
        class="size-5 shrink-0 accent-primary"
        required
        bind:checked={fields.adult}
        {...problemAttributes('adult')}
      />
      {m['household-setup.adult']()}
    </label>
    <FieldProblem id="adult-problem" problem={problemOf('adult')} />
  </div>
  {#if terms}
    <div class="flex flex-col gap-1">
      <label class="flex min-h-11 items-center gap-3">
        <input
          id="terms"
          name="terms"
          type="checkbox"
          class="size-5 shrink-0 accent-primary"
          required
          bind:checked={fields.terms}
          {...problemAttributes('terms')}
        />
        {m['household-setup.terms']()}
      </label>
      <a
        href={terms}
        target="_blank"
        rel="external noopener noreferrer"
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['household-setup.read-terms']()}
      </a>
      <FieldProblem id="terms-problem" problem={problemOf('terms')} />
    </div>
  {/if}
</fieldset>
