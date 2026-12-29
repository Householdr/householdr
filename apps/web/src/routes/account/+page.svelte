<script lang="ts">
  import { resolve } from '$app/paths';
  import AccessibilityLink from '#lib/components/AccessibilityLink.svelte';
  import CalendarAddress from '#lib/components/CalendarAddress.svelte';
  import Card from '#lib/components/Card.svelte';
  import CultureChoice from '#lib/components/CultureChoice.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import FieldProblem from '#lib/components/FieldProblem.svelte';
  import PrivacyLink from '#lib/components/PrivacyLink.svelte';
  import ThemeChoice from '#lib/components/ThemeChoice.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useFormerHouseholds } from '#lib/hooks/use-former-households.svelte.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  /** What the form shows: what was typed when saving didn't work, the saved name otherwise. */
  const values = $derived(form?.values ?? data.details);
  /** Why the name wasn't accepted, next to its field (UI-10). */
  const problem = $derived(form?.invalid ? m['account.name-invalid']() : undefined);

  const former = useFormerHouseholds(
    () => data,
    () => form?.shown,
  );
</script>

<svelte:head>
  <title>{m['account.page-title']()}</title>
</svelte:head>

<main class="mx-auto flex w-full max-w-sm flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">{m['account.title']()}</h1>

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.conflict}
      <ErrorSummary heading={m['account.failed']()} message={m['account.conflict']()} />
      <!-- The name as saved now, to compare with what is still in the form (ADR-0019 §5). -->
      <p class="rounded-lg bg-muted p-4 wrap-break-word">
        {m['account.name-now']({ name: form.conflict })}
      </p>
    {:else if problem}
      <ErrorSummary
        heading={m['account.failed']()}
        message={m['household-setup.check']()}
        fields={[{ id: 'name', problem }]}
      />
    {/if}
  {/key}

  <p role="status" class="empty:hidden">{form?.saved ? m['account.saved']() : ''}</p>

  <Card>
    <form method="POST" action="?/name" use:enhance class="flex flex-col gap-4">
      <input type="hidden" name="version" value={values.version} />
      <div class="flex flex-col gap-2">
        <Label for="name">{m['account.name']()}</Label>
        <Input
          id="name"
          name="name"
          autocomplete="name"
          required
          maxlength={100}
          value={values.name}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? 'name-hint name-problem' : 'name-hint'}
        />
        <p id="name-hint" class="text-sm text-muted-foreground">{m['account.name-hint']()}</p>
        <FieldProblem id="name-problem" {problem} />
      </div>
      <Button type="submit">{m['account.save-name']()}</Button>
    </form>

    <!-- A managed account has no address of its own (ADR-0010 §7). -->
    {#if data.details.email !== null}
      <dl class="flex flex-col gap-1">
        <dt class="text-sm font-medium">{m['account.email']()}</dt>
        <dd class="wrap-break-word">{data.details.email}</dd>
      </dl>
      <a
        href={resolve('/security#email')}
        class="flex min-h-11 items-center self-start underline underline-offset-4"
      >
        {m['account.change-email']()}
      </a>
    {/if}
  </Card>

  {#if data.culture}
    <CultureChoice
      culture={data.culture}
      version={data.details.version}
      saved={data.cultureSaved && !form}
      refused={form?.culture}
      locale={data.locale}
    />
  {/if}

  <ThemeChoice current={data.theme} saved={data.themeSaved && !form} />

  {#if former.households.length > 0 || former.problem}
    <Card as="section" aria-labelledby="former-title">
      <h2 id="former-title" class="text-lg font-semibold">{m['account.former-title']()}</h2>
      {#key form}
        {#if former.problem}
          <ErrorSummary heading={m['account.former-failed']()} message={former.problem} />
          <!-- The choice as saved now, to compare with the one still in the form (ADR-0019 §5). -->
          {#if former.now}
            <p class="rounded-lg bg-muted p-4 wrap-break-word">{former.now}</p>
          {/if}
        {/if}
      {/key}
      <p role="status" class="wrap-break-word empty:hidden">{former.saved}</p>
      {#if former.households.length > 0}
        <p>{m['account.former-intro']()}</p>
      {/if}
      {#each former.households as household (household.member)}
        <form
          method="POST"
          action="?/shown"
          use:enhance={former.save}
          class="flex flex-col gap-4 not-first:border-t not-first:pt-4"
        >
          <input type="hidden" name="household" value={household.householdId} />
          <input type="hidden" name="member" value={household.member} />
          <input type="hidden" name="version" value={household.version} />
          <fieldset
            aria-describedby="until-{household.member}"
            class="flex min-w-0 flex-col gap-2 wrap-break-word"
          >
            <legend class="mb-2 font-semibold wrap-anywhere">{household.legend}</legend>
            <p id="until-{household.member}" class="text-sm text-muted-foreground">
              {household.until}
            </p>
            {#each household.options as option (option.value)}
              <!-- The label around the radio makes the whole line its target (UI-8). -->
              <label class="flex min-h-11 items-center gap-3">
                <input
                  type="radio"
                  name="shownAs"
                  value={option.value}
                  required
                  checked={option.checked}
                  class="size-5 shrink-0 accent-primary"
                />
                <span class="min-w-0 wrap-break-word">{option.label}</span>
              </label>
            {/each}
          </fieldset>
          <!-- Described by the day too, which tells two stays in one household apart. -->
          <Button
            type="submit"
            variant="outline"
            aria-describedby="until-{household.member}"
            class="h-auto min-h-11 whitespace-normal"
          >
            <span class="min-w-0 wrap-break-word">{household.save}</span>
          </Button>
        </form>
      {/each}
    </Card>
  {/if}

  {#if data.calendar}
    <CalendarAddress
      calendar={data.calendar}
      waitDays={data.waitDays}
      locale={data.locale}
      sent={form?.calendar}
    />
  {/if}

  <!-- Not of a managed account, which its guardians run (ADR-0010 §7, ADR-0012 §6). -->
  {#if data.dataExport}
    <Card as="section" aria-labelledby="data-title">
      <h2 id="data-title" class="text-lg font-semibold">
        {m['account.data-title']()}
      </h2>
      {#key form}
        {#if form?.exportLater}
          <ErrorSummary heading={m['account.data-failed']()} message={m['account.data-later']()} />
        {/if}
      {/key}
      <p>{m['account.data-intro']()}</p>
      <p role="status" class="empty:hidden">
        {data.dataExport.state === 'preparing' ? m['account.data-preparing']() : ''}
      </p>
      {#if !data.waitDays && (data.dataExport.state === 'ready' || data.dataExport.state === 'downloaded')}
        <p>{m['account.data-ready']()}</p>
      {/if}
      {#if data.waitDays}
        <!-- After a recovery with a code (ADR-0030 §2). -->
        <p>{m['recovery-wait.action']({ count: data.waitDays })}</p>
      {:else if data.dataExport.state !== 'preparing' && data.dataExport.confirm}
        <!-- Asking for a copy and downloading it need a recent sign-in (ADR-0010 §6,
           clarification); the security page says so. -->
        <p>{m['remove.confirm']()}</p>
        <a
          href={resolve('/security?confirm=data-export')}
          class="flex min-h-11 items-center self-start underline underline-offset-4"
        >
          {m['remove.confirm-link']()}
        </a>
      {:else}
        {#if data.dataExport.state === 'ready' || data.dataExport.state === 'downloaded'}
          <Button href={resolve('/account/export')} data-sveltekit-reload>
            {m['account.data-download']()}
          </Button>
        {/if}
        {#if data.dataExport.state === 'none' || data.dataExport.state === 'downloaded'}
          <form method="POST" action="?/export" use:enhance class="flex flex-col">
            <Button type="submit" variant="outline">
              {data.dataExport.state === 'none'
                ? m['account.data-ask']()
                : m['account.data-again']()}
            </Button>
          </form>
        {/if}
      {/if}
    </Card>
  {/if}

  {#if data.mayStart}
    <a
      href={resolve('/households/new')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['new-household.title']()}
    </a>
  {/if}

  <PrivacyLink href={data.privacy} />
  <AccessibilityLink href={data.accessibility} />

  {#if data.dataExport}
    <a
      href={resolve('/account/delete')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['account.delete']()}
    </a>
  {/if}

  <a href={resolve('/')} class="flex min-h-11 items-center self-start underline underline-offset-4">
    {m['notification-settings.back']()}
  </a>
</main>
