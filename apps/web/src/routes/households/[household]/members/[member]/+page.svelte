<script lang="ts">
  import { resolve } from '$app/paths';
  import AskGuardians from '#lib/components/AskGuardians.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance } from '#lib/enhance.js';
  import { dayText } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import type { ProfileProblem } from '@householdr/application';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  /** What the form shows: what was entered when saving didn't work, the profile otherwise. */
  const values = $derived(form?.values ?? { ...data.profile, consent: false });

  const roles = [
    { value: 'adult', id: 'role-adult', label: m['household.adult'] },
    { value: 'child', id: 'role-child', label: m['household.child'] },
  ] as const;

  /**
   * Why a child can't be made an adult yet, with the birth date kept, as its field is hidden then.
   * Without one, they were changed on another device since.
   */
  const underAge = () =>
    data.profile.birthDate
      ? m['profile.under-age']({ date: dayText(data.profile.birthDate, data.locale) })
      : m['profile.invalid-role']();
  /** Why the server refused a correction, in words, next to the field it is about (CODE-13). */
  const problems: Record<ProfileProblem, { id: string; problem: () => string }> = $derived({
    name: {
      id: 'name',
      problem: data.own ? m['account.name-invalid'] : m['household.invalid-name'],
    },
    role: { id: 'role-adult', problem: m['profile.invalid-role'] },
    underAge: { id: 'role-adult', problem: underAge },
    birthDate: { id: 'birth-date', problem: m['household.invalid-birth-date'] },
    adult: { id: 'birth-date', problem: m['profile.is-adult'] },
    consent: { id: 'consent', problem: m['profile.invalid-consent'] },
  });
  const refused = $derived(
    (form?.problems ?? []).map((key) => ({
      id: problems[key].id,
      problem: problems[key].problem(),
    })),
  );
  const problemOf = (id: string) => refused.find((field) => field.id === id)?.problem;
  /** A field's own attributes for its problem, if the server refused it (UI-10). */
  const problemAttributes = (id: string) =>
    problemOf(id) === undefined
      ? {}
      : { 'aria-invalid': true, 'aria-describedby': `${id}-problem` };
  /** The name's hint, for one's own, and its problem, if it has one. */
  const nameDescribedBy = $derived(
    [data.own && 'name-hint', problemOf('name') && 'name-problem'].filter(Boolean).join(' ') ||
      undefined,
  );
  /** The birth date's hint, which a child's has, and its problem, if it has one. */
  const birthDateDescribedBy = $derived(
    [
      data.profile.role === 'child' && 'birth-date-hint',
      problemOf('birth-date') && 'birth-date-problem',
    ]
      .filter(Boolean)
      .join(' ') || undefined,
  );
</script>

<svelte:head>
  <title>
    {data.own
      ? m['profile.own-page-title']({ household: data.household })
      : m['profile.page-title']({ name: data.profile.name, household: data.household })}
  </title>
</svelte:head>

{#snippet correction()}
  <!--
    What was saved stays in the form: resetting it would show the role from before. The profile is
    loaded again after a refusal too, as without JavaScript: the consent depends on its role now.
  -->
  <form
    method="POST"
    use:enhance={() =>
      ({ update }) =>
        update({ reset: false, refreshAll: true })}
    class="group flex flex-col gap-4"
  >
    <input type="hidden" name="version" value={values.version} />
    <div class="flex flex-col gap-2">
      <Label for="name">{data.own ? m['account.name']() : m['household.name']()}</Label>
      <Input
        id="name"
        name="name"
        autocomplete="off"
        required
        maxlength={100}
        value={values.name}
        aria-invalid={problemOf('name') ? true : undefined}
        aria-describedby={nameDescribedBy}
      />
      {#if data.own}
        <p id="name-hint" class="text-sm text-muted-foreground">
          {m['profile.own-hint']({ household: data.household })}
        </p>
      {/if}
      <FieldProblem id="name-problem" problem={problemOf('name')} />
    </div>
    {#if data.details}
      <fieldset class="flex min-w-0 flex-col gap-2">
        <legend class="mb-2 font-semibold">{m['profile.role']()}</legend>
        <!--
          Drawn again once saved: a birth date of 18 or older makes Adult of the Child chosen here,
          which an unchanged value wouldn't show (ADR-0029).
        -->
        {#key data.profile.version}
          {#each roles as role (role.value)}
            <!-- The label around the radio makes the whole line its target (UI-8). -->
            <label class="flex min-h-11 items-center gap-3">
              <input
                id={role.id}
                type="radio"
                name="role"
                value={role.value}
                required
                checked={values.role === role.value}
                class="size-5 shrink-0 accent-primary"
                {...problemAttributes(role.id)}
              />
              <span>{role.label()}</span>
            </label>
          {/each}
        {/key}
        <FieldProblem id="role-adult-problem" problem={problemOf('role-adult')} />
      </fieldset>
    {/if}
    <!-- Only a child has these, shown while Child is chosen, also without JavaScript (CODE-13). -->
    {#if data.details}
      <div class="hidden flex-col gap-2 group-has-[#role-child:checked]:flex">
        <Label for="birth-date">{m['household.birth-date']()}</Label>
        <Input
          id="birth-date"
          name="birthDate"
          type="date"
          value={values.birthDate ?? ''}
          {...problemAttributes('birth-date')}
          aria-describedby={birthDateDescribedBy}
        />
        {#if data.profile.role === 'child'}
          <p id="birth-date-hint" class="text-sm text-muted-foreground">
            {m['profile.adult-hint']()}
          </p>
        {/if}
        <FieldProblem id="birth-date-problem" problem={problemOf('birth-date')} />
      </div>
    {/if}
    {#if data.details && data.profile.role !== 'child'}
      <div class="hidden flex-col gap-1 group-has-[#role-child:checked]:flex">
        <!-- Never ticked before the head ticks it (PRIN-14). -->
        <!-- The language of the sentence, which the consent is kept with (ADR-0010 §9). -->
        <input type="hidden" name="shown-in" value={getLocale()} />
        <label class="flex min-h-11 items-start gap-3 py-2">
          <input
            id="consent"
            name="consent"
            type="checkbox"
            class="mt-0.5 size-5 shrink-0 accent-primary"
            checked={values.consent}
            {...problemAttributes('consent')}
          />
          {m['profile.child-consent']()}
        </label>
        <FieldProblem id="consent-problem" problem={problemOf('consent')} />
        <p class="text-sm text-muted-foreground">{m['profile.invitation-ends']()}</p>
      </div>
    {/if}
    {#if !data.own}
      <p class="text-sm text-muted-foreground">{m['profile.logged']()}</p>
    {/if}
    <Button
      type="submit"
      name={data.guarded ? 'ask' : undefined}
      value={data.guarded ? 'yes' : undefined}
      class="h-auto min-h-11 w-full"
    >
      <span class="min-w-0 whitespace-normal">
        {data.guarded ? m['guardian-requests.ask']() : m['profile.save']()}
      </span>
    </Button>
  </form>
{/snippet}

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold wrap-break-word">
    {data.own
      ? m['profile.own-title']({ household: data.household })
      : m['profile.title']({ name: data.profile.name })}
  </h1>

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.current}
      <ErrorSummary heading={m['settings.failed']()} message={m['profile.conflict']()} />
      <!-- The profile as it is now, to compare with what is still in the form (ADR-0019 §5). -->
      <section aria-labelledby="current" class="flex flex-col gap-2 rounded-lg bg-muted p-4">
        <h2 id="current" class="font-semibold">{m['profile.current']()}</h2>
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt>{m['household.name']()}</dt>
          <dd class="wrap-break-word">{form.current.name}</dd>
          {#if data.details}
            <dt>{m['profile.role']()}</dt>
            <dd>
              {form.current.role === 'child' ? m['household.child']() : m['household.adult']()}
            </dd>
          {/if}
          {#if form.current.birthDate}
            <dt>{m['household.birth-date']()}</dt>
            <dd>
              <time datetime={form.current.birthDate}>
                {dayText(form.current.birthDate, data.locale)}
              </time>
            </dd>
          {/if}
        </dl>
      </section>
    {:else if form?.guarded}
      <ErrorSummary
        heading={m['settings.failed']()}
        message={data.guarded
          ? m['guardian-requests.not-alone']()
          : m['profile.guarded']({ name: data.profile.name })}
      />
    {:else if form?.later}
      <ErrorSummary
        heading={m['guardian-requests.not-asked']()}
        message={m['guardian-requests.later']()}
      />
    {:else if form?.problems}
      <ErrorSummary
        heading={m['settings.failed']()}
        message={m['household.check']()}
        fields={refused}
      />
    {/if}
  {/key}

  <p role="status" class="empty:hidden">{form?.saved ? m['profile.saved']() : ''}</p>

  {#if data.guarded}
    <AskGuardians asked={data.asked} confirm={false}>{@render correction()}</AskGuardians>
  {:else}
    {@render correction()}
  {/if}

  {#if data.accountToLink}
    <!-- Before setting up a device, which makes another account for the child (ADR-0010 §9). -->
    <a
      href={resolve('/households/[household]/members/[member]/link-account', params)}
      class="flex min-h-11 items-center self-start wrap-anywhere underline underline-offset-4"
    >
      {m['profile.link-account']({ name: data.profile.name })}
    </a>
  {/if}

  {#if data.deviceToSetUp}
    <a
      href={resolve('/approve-device')}
      class="flex min-h-11 items-center self-start wrap-break-word underline underline-offset-4"
    >
      {m['profile.set-up-device']({ name: data.profile.name })}
    </a>
  {:else if data.hasConsentAge}
    <p class="wrap-break-word">{m['child.consent-age']({ name: data.profile.name })}</p>
  {/if}

  {#if data.deletable}
    <a
      href={resolve('/households/[household]/members/[member]/delete', params)}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['profile.delete']({ name: data.profile.name })}
    </a>
  {/if}

  <a
    href={resolve('/households/[household]', params)}
    class="flex min-h-11 items-center self-start underline underline-offset-4"
  >
    {m['settings.back']()}
  </a>
</main>
